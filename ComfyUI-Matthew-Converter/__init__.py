import json, re, uuid, copy
from pathlib import Path
from aiohttp import web
from server import PromptServer
import nodes
from comfy_execution.graph_utils import GraphBuilder

ROOT = Path(__file__).parent / "generated"
ROOT.mkdir(exist_ok=True)
NODE_CLASS_MAPPINGS = {}
NODE_DISPLAY_NAME_MAPPINGS = {}
WEB_DIRECTORY = "./js"


def specs(kind, named=None, optional_socketless=None):
    s = nodes.NODE_CLASS_MAPPINGS[kind].INPUT_TYPES()
    result = {}

    def walk(schema, prefix=""):
        for name, spec in {
            **schema.get("required", {}),
            **schema.get("optional", {}),
        }.items():
            key = prefix + name
            result[key] = spec
            if (
                optional_socketless is not None
                and name in schema.get("optional", {})
                and name not in schema.get("required", {})
                and len(spec) > 1
                and isinstance(spec[1], dict)
                and spec[1].get("socketless") is True
            ):
                optional_socketless.add(key)
            if str(spec[0]) == "COMFY_DYNAMICCOMBO_V3":
                for option in spec[1].get("options", []):
                    if named is None or option["key"] == named.get(key):
                        walk(option.get("inputs", {}), key + ".")

    walk(s)
    return result


def flatten_graph(g, definitions):
    # Resolve nested ports by slot, not by display name or duplicated link IDs.
    defs = {d["id"]: d for d in definitions}
    flat = dict(g, nodes=[], links=[])
    next_node = 0
    next_link = 0

    def expand(scope, external, stack):
        nonlocal next_node, next_link
        if scope["id"] in stack:
            raise ValueError("Recursive subgraph cycle")
        stack = stack + (scope["id"],)
        ns = {n["id"]: n for n in scope["nodes"]}
        ls = {l["id"]: l for l in scope["links"]}
        cache = {}
        visiting = set()

        def resolve(lid):
            l = ls[lid]
            i = l["origin_id"]
            slot = l["origin_slot"]
            if i == scope["inputNode"]["id"]:
                return external[slot]
            return build(i)[slot]

        def connect(src, target, slot, typ):
            nonlocal next_link
            next_link += 1
            flat["links"].append(
                dict(
                    id=next_link,
                    origin_id=src[0],
                    origin_slot=src[1],
                    target_id=target,
                    target_slot=slot,
                    type=typ,
                )
            )
            return next_link

        def build(i):
            nonlocal next_node
            if i in cache:
                return cache[i]
            if i in visiting:
                raise ValueError("Cycle in subgraph")
            visiting.add(i)
            n = ns[i]
            kind = n["type"]
            if kind in defs:
                if n.get("mode", 0) != 0:
                    raise ValueError("Nested subgraph bypass not supported: " + kind)
                vals = n.get("widgets_values_named", {})
                ext = []
                for slot, p in enumerate(n.get("inputs", [])):
                    if p.get("link") is not None:
                        ext.append(resolve(p["link"]))
                    elif p["name"] in vals:
                        ext.append(("literal", vals[p["name"]]))
                    else:
                        ext.append(("omit", None))
                result = expand(defs[kind], ext, stack)
            else:
                next_node += 1
                nid = next_node
                nn = copy.deepcopy(n)
                nn["id"] = nid
                named = nn.setdefault("widgets_values_named", {})
                for slot, p in enumerate(nn.get("inputs", [])):
                    if p.get("link") is None:
                        continue
                    src = resolve(p["link"])
                    if src[0] == "literal":
                        p["link"] = None
                        named[p["name"]] = src[1]
                    elif src[0] == "omit":
                        p["link"] = None
                    else:
                        p["link"] = connect(src, nid, slot, p["type"])
                flat["nodes"].append(nn)
                result = [(nid, slot) for slot in range(len(n.get("outputs", [])))]
            cache[i] = result
            visiting.remove(i)
            return result

        result = []
        for p in scope["outputs"]:
            lids = list(dict.fromkeys(p.get("linkIds") or []))
            if len(lids) != 1:
                raise ValueError("Unsupported output: " + p["name"])
            result.append(resolve(lids[0]))
        return result

    outputs = expand(
        g, [(g["inputNode"]["id"], i) for i in range(len(g["inputs"]))], ()
    )
    flat["outputs"] = copy.deepcopy(g["outputs"])
    for i, (p, src) in enumerate(zip(flat["outputs"], outputs)):
        if not isinstance(src[0], int):
            raise ValueError("Unsupported literal output")
        next_link += 1
        flat["links"].append(
            dict(
                id=next_link,
                origin_id=src[0],
                origin_slot=src[1],
                target_id=g["outputNode"]["id"],
                target_slot=i,
                type=p["type"],
            )
        )
        p["linkIds"] = [next_link]
    return flat


def compile_graph(g, instance):
    ns = {n["id"]: n for n in g["nodes"]}
    links = {l["id"]: l for l in g["links"]}
    ins = g["inputs"]
    exposed = {}
    defaults = instance.get("widgets_values_named", {})

    def source(lid, seen=()):
        l = links[lid]
        i, slot = l["origin_id"], l["origin_slot"]
        if i == g["inputNode"]["id"]:
            return ["input", slot]
        if i in seen:
            raise ValueError("Cyclic bypass")
        n = ns[i]
        mode = n.get("mode", 0)
        if mode == 4:
            typ = n["outputs"][slot]["type"]
            candidates = [
                p for p in n["inputs"] if p.get("link") is not None and p["type"] == typ
            ]
            if len(candidates) == 1:
                return source(candidates[0]["link"], seen + (i,))
            if not candidates:
                return ["omit"]
            raise ValueError("Ambiguous bypass: " + n["type"])
        if mode != 0:
            raise ValueError("Unsupported node mode: " + n["type"])
        return ["node", i, slot]

    plan = {}
    visiting = set()

    def visit(i):
        if i in plan:
            return
        if i in visiting:
            raise ValueError("Cycle")
        visiting.add(i)
        n = ns[i]
        kind = n["type"]
        schema = specs(kind)
        args = {}
        named = n.get("widgets_values_named", {})
        optional_socketless = set()
        schema = specs(kind, named, optional_socketless)
        for p in n.get("inputs", []):
            name = p["name"]
            if name not in schema:
                if (
                    "." in name
                    and name.split(".")[0] in schema
                    and (p.get("link") is not None or name in named)
                ):
                    raise ValueError(
                        "Unsupported or inactive dynamic input: " + kind + "." + name
                    )
                continue
            if p.get("link") is not None:
                s = source(p["link"])
                if s[0] == "omit":
                    continue
                if s[0] == "node":
                    visit(s[1])
                if s[0] == "input":
                    exposed.setdefault(s[1], []).append([kind, name])
                args[name] = s
            elif name in named:
                args[name] = ["literal", named[name]]
            elif "widget" in p and name not in optional_socketless:
                raise ValueError("Missing named widget value: " + kind + "." + name)
        # Dynamic selectors are fixed inside generated nodes for now.
        for name, spec in schema.items():
            if str(spec[0]) == "COMFY_DYNAMICCOMBO_V3" and name in args:
                if args[name][0] != "literal":
                    raise ValueError(
                        "Exposed or linked dynamic selector not supported: "
                        + kind
                        + "."
                        + name
                    )
                selected = args[name][1]
                option = next(
                    (o for o in spec[1].get("options", []) if o["key"] == selected),
                    None,
                )
                if option is None:
                    raise ValueError("Invalid dynamic selection: " + kind + "." + name)
                for child in option.get("inputs", {}).get("required", {}):
                    key = name + "." + child
                    if key not in args:
                        raise ValueError("Missing dynamic input: " + kind + "." + key)
        required = nodes.NODE_CLASS_MAPPINGS[kind].INPUT_TYPES().get("required", {})
        if set(required) - set(args):
            raise ValueError(
                "Missing required inputs: "
                + kind
                + " "
                + str(set(required) - set(args))
            )
        plan[i] = [kind, args]
        visiting.remove(i)

    outs = []
    for p in g["outputs"]:
        unique_ids = list(dict.fromkeys(p.get("linkIds") or []))
        if len(unique_ids) != 1:
            raise ValueError(
                f"Unsupported output {p['name']}: expected one distinct link, found {len(unique_ids)} ({unique_ids})"
            )
        s = source(unique_ids[0])
        outs.append(s)
        if s[0] == "node":
            visit(s[1])
        else:
            raise ValueError("Direct or bypassed output not supported")
    fields = []
    used = set()
    for i, p in enumerate(ins):
        if i not in exposed:
            raise ValueError("Unused input: " + p["name"])
        name = re.sub(r"\W", "_", p.get("label") or p["name"]).lower()
        name = name or "input"
        if name[0].isdigit():
            name = "input_" + name
        if name in used:
            name += f"_{i}"
        used.add(name)
        fields.append(
            {
                "name": name,
                "targets": exposed[i],
                "default": defaults.get(p["name"]),
                "has_default": p["name"] in defaults,
            }
        )
    return {
        "fields": fields,
        "plan": list(plan.items()),
        "outputs": outs,
        "return_types": [p["type"] for p in g["outputs"]],
        "return_names": [
            p.get("label") or p.get("name") or p["type"] for p in g["outputs"]
        ],
    }


# Organizer metadata is presentation-only; never add a field to INPUT_TYPES.
ORGANIZER_KEY = "matthew.organizer.sections"


def convert_organizer_sections(graph, instance, fields):
    properties = instance.get("properties")
    raw = properties.get(ORGANIZER_KEY) if isinstance(properties, dict) else None
    if (
        not isinstance(raw, dict)
        or raw.get("version") != 1
        or not isinstance(raw.get("sections"), list)
    ):
        return {"version": 1, "sections": []}
    # Each compiled field corresponds to the same external input slot.
    # Prefer the exact widget / input name over its display label.
    inputs = graph.get("inputs", [])
    host_inputs = instance.get("inputs", [])
    if len(inputs) != len(fields):
        return {"version": 1, "sections": []}
    primary = {}
    aliases = {}

    def add(mapping, name, idx):
        if isinstance(name, str) and name:
            choices = mapping.setdefault(name, [])
            if idx not in choices:
                choices.append(idx)

    for idx, port in enumerate(inputs):
        add(primary, port.get("name"), idx)
        add(aliases, port.get("label"), idx)
        # Match host slot by name; fall back to slot order only when the
        # corresponding name agrees. The actual promoted widget can have a
        # different name from the subgraph boundary input.
        same = [h for h in host_inputs if h.get("name") == port.get("name")]
        host = (
            same[0]
            if len(same) == 1
            else (
                host_inputs[idx]
                if idx < len(host_inputs)
                and host_inputs[idx].get("name") == port.get("name")
                else {}
            )
        )
        widget = host.get("widget")
        if isinstance(widget, dict):
            add(primary, widget.get("name"), idx)
        elif isinstance(widget, str):
            add(primary, widget, idx)
        add(aliases, host.get("label"), idx)

    result = []
    used = set()
    for section in raw["sections"][:100]:
        if not isinstance(section, dict):
            continue
        sid, title, before = (
            section.get("id"),
            section.get("title"),
            section.get("before"),
        )
        occurrence = section.get("occurrence")
        if (
            not isinstance(sid, str)
            or sid in used
            or not isinstance(title, str)
            or not title.strip()
            or not isinstance(before, str)
            or type(occurrence) is not int
            or occurrence < 0
        ):
            continue
        choices = primary.get(before) or aliases.get(before) or []
        if occurrence >= len(choices):
            # A section before a frontend-only widget (e.g. control-after-
            # generate) may not have a generated counterpart.
            print("[Matthew Converter] Organizer anchor not exported:", before)
            continue
        name = fields[choices[occurrence]]["name"]
        color = section.get("color")
        if not isinstance(color, str) or not re.fullmatch(r"#[0-9a-fA-F]{6}", color):
            color = "#a9c5e1"
        result.append(
            {
                "id": sid,
                "title": title.strip()[:100],
                "color": color,
                "before": name,
                "occurrence": 0,
            }
        )
        used.add(sid)
    return {"version": 1, "sections": result}


def make_class(d):
    class Generated:
        CATEGORY = "Matthew"
        MATTHEW_ORGANIZER_SECTIONS = d.get(
            "organizer_sections", {"version": 1, "sections": []}
        )
        FUNCTION = "expand"
        RETURN_TYPES = tuple(d["return_types"])
        RETURN_NAMES = tuple(d.get("return_names", d["return_types"]))

        @classmethod
        def INPUT_TYPES(cls):
            result = {}
            for f in d["fields"]:
                kind, name = f["targets"][0]
                spec = specs(kind)[name]
                opts = dict(spec[1]) if len(spec) > 1 else {}
                if f["has_default"]:
                    opts["default"] = f["default"]
                result[f["name"]] = (spec[0], opts) if opts else (spec[0],)
            return {"required": result}

        def expand(self, **kwargs):
            graph = GraphBuilder()
            built = {}

            def resolve(s):
                if s[0] == "literal":
                    return s[1]
                if s[0] == "input":
                    return kwargs[d["fields"][s[1]]["name"]]
                return built[s[1]].out(s[2])

            for i, (kind, args) in d["plan"]:
                built[i] = graph.node(kind, **{k: resolve(v) for k, v in args.items()})
            return {
                "result": tuple(resolve(s) for s in d["outputs"]),
                "expand": graph.finalize(),
            }

    return Generated


def named_path(title, node_id, current=None):
    # Windows-safe filename; keep the internal node ID unchanged.
    stem = (
        re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", title).strip(" .")[:120].rstrip(" .")
        or "Matthew Node"
    )
    if re.match(r"^(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)", stem, re.I):
        stem = "_" + stem
    occupied = {p.name.casefold() for p in ROOT.iterdir() if p != current}
    candidate = ROOT / (stem + ".json")
    i = 2
    while candidate.name.casefold() in occupied:
        candidate = ROOT / (f"{stem} ({i}).json")
        i += 1
    return candidate


for path in ROOT.glob("*.json"):
    try:
        d = json.loads(path.read_text(encoding="utf-8"))
        NODE_CLASS_MAPPINGS[d["id"]] = make_class(d)
        NODE_DISPLAY_NAME_MAPPINGS[d["id"]] = d["title"]
    except Exception as e:
        print("[Matthew Converter]", path, e)


@PromptServer.instance.routes.get("/matthew_converter/sections")
async def organizer_sections(request):
    return web.json_response(
        {
            key: cls.MATTHEW_ORGANIZER_SECTIONS
            for key, cls in NODE_CLASS_MAPPINGS.items()
            if key.startswith("MatthewGenerated_")
            and hasattr(cls, "MATTHEW_ORGANIZER_SECTIONS")
        }
    )


@PromptServer.instance.routes.post("/matthew_converter/convert")
async def convert(request):
    try:
        data = await request.json()
        title = data["title"].strip()
        if not title or len(title) > 120:
            raise ValueError("Invalid title")
        matches = []
        for path in ROOT.glob("*.json"):
            old = json.loads(path.read_text(encoding="utf-8"))
            if old["title"].strip().casefold() == title.casefold():
                matches.append((path, old))
        if len(matches) > 1:
            raise ValueError(
                "Multiple nodes with this name already exist. Move obsolete JSON files outside generated first."
            )
        if matches:
            path, old = matches[0]
            if data.get("overwrite_id") != old["id"]:
                return web.json_response(
                    {"exists": True, "id": old["id"], "title": old["title"]}, status=409
                )
            running, pending = PromptServer.instance.prompt_queue.get_current_queue()
            if running or pending:
                raise ValueError(
                    "Wait until the execution queue is empty before overwriting a node."
                )
            node_id = old["id"]
        else:
            if data.get("overwrite_id"):
                raise ValueError("Original node no longer exists; retry conversion")
            node_id = "MatthewGenerated_" + uuid.uuid4().hex
            path = None
        g = data["subgraph"]
        definitions = data.get("definitions", [])
        if any(n["type"] in {s["id"] for s in definitions} for n in g["nodes"]):
            g = flatten_graph(g, definitions)
        d = compile_graph(g, data["instance"])
        d.update(id=node_id, title=title)
        try:
            d["organizer_sections"] = convert_organizer_sections(
                g, data["instance"], d["fields"]
            )
        except Exception as e:
            print("[Matthew Converter] Organizer metadata skipped:", e)
            d["organizer_sections"] = {"version": 1, "sections": []}
        cls = make_class(d)
        cls.INPUT_TYPES()  # Validate the exposed schema before saving.
        cls.RELATIVE_PYTHON_MODULE = __name__
        old_path = path
        path = named_path(title, node_id, old_path)
        # Avoid case-only renames on Windows.
        if old_path is not None and old_path.name.casefold() == path.name.casefold():
            path = old_path
        tmp = ROOT / (node_id + ".tmp")
        tmp.write_text(json.dumps(d, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(path)
        if old_path is not None and old_path != path:
            try:
                old_path.unlink()
            except OSError:
                path.unlink()
                raise
        NODE_CLASS_MAPPINGS[node_id] = cls
        NODE_DISPLAY_NAME_MAPPINGS[node_id] = title
        nodes.NODE_CLASS_MAPPINGS[node_id] = cls
        nodes.NODE_DISPLAY_NAME_MAPPINGS[node_id] = title
        print("[Matthew Converter] Registered live:", title, node_id)
        try:
            PromptServer.instance.send_sync(
                "matthew_converter.sections",
                {"id": node_id, "data": d["organizer_sections"]},
            )
        except Exception as e:
            # Cosmetic metadata must never make an otherwise successful conversion fail.
            print("[Matthew Converter] Organizer event:", e)
        return web.json_response(
            {
                "title": title,
                "id": node_id,
                "overwritten": bool(matches),
                "registered": True,
            }
        )
    except Exception as e:
        return web.json_response({"error": str(e)}, status=400)
