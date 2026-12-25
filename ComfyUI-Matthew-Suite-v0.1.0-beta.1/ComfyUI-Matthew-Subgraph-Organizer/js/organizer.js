import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import {
    KEY, FOLD_KEY, VERSION, HEIGHT, DEFAULT_COLOR, normalize, widgetEntries, anchorKey,
    layoutSpacers, paintSections, foldedIds, withWidgetProjection, filterFoldedWidgets, sectionHit
} from "./sections.mjs";
import { createVueSections } from "./vue_sections.mjs";

const NAME = "Matthew Subgraph Organizer";
const installed = new WeakMap();
const patchedCanvases = new WeakSet();
const pointerCanvases = new WeakSet();
const warn = (...args) => console.warn("[" + NAME + "]", ...args);
const isVue = () => Boolean(globalThis.LiteGraph?.vueNodesMode);
let openedDialog;
const generatedDefaults = new Map();
const liveUpdates = new Map();
let refreshTimer;
let vueSections;
const isGenerated = node => typeof node?.type === "string" && node.type.startsWith("MatthewGenerated_");

function refreshVisible(type = null) {
    const nodes = app.canvas?.graph?._nodes || app.graph?._nodes || [];
    for (const node of nodes) {
        if (!isGenerated(node) || (type && node.type !== type) || node.properties?.[KEY]) continue;
        safeAttach(node);
        try {
            if (!isVue()) node.arrange?.();
            node.setDirtyCanvas?.(true, true);
        } catch (err) { warn("Could not update generated-node layout", err); }
    }
    app.canvas?.setDirty?.(true, true);
    vueSections?.schedule();
}

function setGeneratedDefaults(id, data) {
    if (!isGenerated({type: id})) return;
    generatedDefaults.set(id, {version: VERSION, sections: normalize(data)});
}

async function loadGeneratedDefaults() {
    const versionsAtRequest = new Map(liveUpdates);
    try {
        const response = await api.fetchApi("/matthew_converter/sections");
        if (!response.ok) return; // Organizer also works without Converter.
        const data = await response.json();
        for (const [id, metadata] of Object.entries(data)) {
            if (liveUpdates.get(id) === versionsAtRequest.get(id)) setGeneratedDefaults(id, metadata);
        }
        refreshVisible();
    } catch (err) { warn("Converter section defaults unavailable", err); }
}

function onGeneratedSections(event) {
    const {id, data} = event.detail || {};
    if (!isGenerated({type: id})) return;
    liveUpdates.set(id, (liveUpdates.get(id) || 0) + 1);
    setGeneratedDefaults(id, data);
    refreshVisible(id);
}


function isSubgraph(node) {
    if (!node) return false;
    try {
        return typeof node.isSubgraphNode === "function"
            ? !!node.isSubgraphNode()
            : !!(node.subgraph && Array.isArray(node.widgets));
    } catch { return false; }
}

function sections(node) {
    const properties = node.properties;
    if (properties && Object.prototype.hasOwnProperty.call(properties, KEY)) {
        return normalize(properties[KEY]);
    }
    return isGenerated(node) ? normalize(generatedDefaults.get(node.type)) : [];
}
function newId() { return globalThis.crypto?.randomUUID?.() || Date.now().toString(36) + Math.random().toString(36).slice(2); }

function redraw(node) {
    node.graph?.change?.();
    node.setDirtyCanvas?.(true, true);
    app.canvas?.setDirty?.(true, true);
    vueSections?.schedule();
}

function foldState(node, state) {
    return state?.foldDisabled || isVue()
        ? new Set() : foldedIds(node.properties?.[FOLD_KEY], sections(node));
}

function measureHidden(node, data, ids) {
    const native = node.getLayoutWidgets?.() || [];
    const hidden = layoutSpacers(node, native, node.widgets, data, new Map(), ids).hidden;
    return [...hidden].reduce((sum, w) => {
        const height = Number(w.computedHeight);
        return sum + (Number.isFinite(height) && height > 0 ? height : HEIGHT);
    }, 0);
}

function setFolded(node, ids) {
    const state = installed.get(node);
    if (isVue()) {
        const data = sections(node);
        const previous = foldedIds(node.properties?.[FOLD_KEY], data);
        ids = foldedIds([...ids], data);
        if (previous.size === ids.size && [...previous].every(id => ids.has(id))) return;
        const graph = node.graph;
        graph?.beforeChange?.();
        try {
            node.properties ||= {};
            if (ids.size) node.properties[FOLD_KEY] = [...ids];
            else delete node.properties[FOLD_KEY];
            redraw(node);
        } finally { graph?.afterChange?.(); }
        return;
    }
    if (!state?.supported || state.foldDisabled || state.failed) return;
    const data = sections(node);
    ids = foldedIds([...ids], data);
    const previous = foldState(node, state);
    if (previous.size === ids.size && [...previous].every(id => ids.has(id))) return;
    const graph = node.graph;
    graph?.beforeChange?.();
    try {
        const oldSize = [Number(node.size?.[0]), Number(node.size?.[1])];
        const oldMin = Number(node.computeSize?.()?.[1]);
        const oldHidden = measureHidden(node, data, previous);
        const newHidden = measureHidden(node, data, ids);
        node.properties ||= {};
        if (ids.size) node.properties[FOLD_KEY] = [...ids];
        else delete node.properties[FOLD_KEY];
        state.hits = [];
        const newMin = Number(node.computeSize?.()?.[1]);
        // Prefer ComfyUI's measured size; use fixed canvas row heights as
        // fallback on frontends whose computeSize ignores the layout list.
        let delta = newMin - oldMin;
        if (!Number.isFinite(delta) || Math.abs(delta) < 1) delta = oldHidden - newHidden;
        if (Number.isFinite(oldSize[0]) && Number.isFinite(oldSize[1]) && Number.isFinite(delta)) {
            const target = Math.max(30, oldSize[1] + delta);
            if (typeof node.setSize === "function") node.setSize([oldSize[0], target]);
            else if (node.size) node.size[1] = target;
        }
        node.arrange?.();
        redraw(node);
    } finally { graph?.afterChange?.(); }
}

function toggleSection(node, id) {
    const state = installed.get(node);
    const current = isVue() ? foldedIds(node.properties?.[FOLD_KEY], sections(node)) : foldState(node, state);
    if (current.has(id)) current.delete(id);
    else current.add(id);
    setFolded(node, current);
}

function disableFolding(node, state, err) {
    state.foldDisabled = true;
    state.hidden = new Set();
    state.hits = [];
    state.active = [];
    warn("Folding unavailable for this node; showing all widgets.", err);
    node.arrange?.();
}

function visualCall(node, state, callback) {
    if (isVue() || state.failed || !state.hidden.size || state.foldDisabled) return callback();
    try {
        return withWidgetProjection(node, state, callback);
    } catch (err) {
        disableFolding(node, state, err);
        return callback();
    }
}

function topNodeAt(canvas, x, y) {
    const graph = canvas.graph || app.graph;
    if (!graph) return null;
    const list = Array.isArray(canvas.visible_nodes) && canvas.visible_nodes.length
        ? canvas.visible_nodes : graph._nodes;
    if (typeof graph.getNodeOnPos === "function") {
        try {
            return graph.getNodeOnPos(x, y, list) || null;
        } catch { /* use bounds fallback */ }
    }
    return Array.from(list || []).reverse().find(node => {
        const pos = node.pos, size = node.size;
        return pos && size && x >= pos[0] && x <= pos[0] + size[0] &&
            y >= pos[1] - 25 && y <= pos[1] + size[1];
    }) || null;
}

function hookPointer(canvas) {
    const element = canvas.canvas;
    if (!element || pointerCanvases.has(element) || typeof document === "undefined") return;
    pointerCanvases.add(element);
    let consumed = null;
    // Capture on the document so the canvas does not start a widget edit
    // or drag when a real painted heading is clicked.
    document.addEventListener("pointerdown", event => {
        if (event.target !== element || app.canvas !== canvas || isVue() ||
            event.button !== 0 || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
        try {
            const coords = canvas.convertEventToCanvasOffset?.(event);
            if (!coords || !Number.isFinite(coords[0]) || !Number.isFinite(coords[1])) return;
            const node = topNodeAt(canvas, coords[0], coords[1]);
            const state = installed.get(node);
            if (!state || state.failed || state.foldDisabled || node.collapsed || node.flags?.collapsed) return;
            const hit = sectionHit(state.hits, coords[0] - node.pos[0], coords[1] - node.pos[1]);
            if (!hit) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            consumed = event.pointerId;
            toggleSection(node, hit.id);
        } catch (err) { warn("Section click failed", err); }
    }, true);
    const finish = event => {
        if (consumed !== null && event.pointerId === consumed) {
            consumed = null;
            if (event.target === element) {
                event.preventDefault();
                event.stopImmediatePropagation();
            }
        }
    };
    document.addEventListener("pointerup", finish, true);
    document.addEventListener("pointercancel", finish, true);
}

function edit(node, add = false, picked = null) {
    const state = installed.get(node);
    if (add && !isVue() && (!state?.supported || state.failed)) {
        alert(NAME + ": classic layout hooks unavailable. Check the console.");
        return;
    }
    const entries = widgetEntries(node.widgets);
    if (add && !entries.length) {
        alert(NAME + ": esponi prima almeno un widget nel subgraph.");
        return;
    }
    openedDialog?.close();
    const draft = sections(node);
    const make = (anchor = entries[0]) => ({
        id: newId(), title: "Section", color: DEFAULT_COLOR,
        before: anchor.before, occurrence: anchor.occurrence
    });
    if (add) draft.push(make(entries.find(e => e.widget === picked) || entries[0]));

    const dialog = document.createElement("dialog");
    openedDialog = dialog;
    dialog.className = "matthew-section-dialog";
    const style = document.createElement("style");
    style.textContent = `
      .matthew-section-dialog{background:#242629;color:#ededed;border:1px solid #50545a;border-radius:12px;padding:20px;width:min(760px,92vw);max-height:82vh;overflow:auto;box-shadow:0 12px 50px #0008;font:14px system-ui,sans-serif}
      .matthew-section-dialog::backdrop{background:#0007}
      .matthew-section-dialog h2{margin:0 0 6px;font-size:19px}
      .matthew-section-dialog p{color:#bfc4ca;margin:0 0 16px;font-size:13px}
      .matthew-section-dialog .heading,.matthew-section-dialog .section-row{display:grid;grid-template-columns:minmax(100px,1fr) minmax(100px,1fr) 54px 38px;gap:8px;align-items:center;margin-bottom:8px}
      .matthew-section-dialog .heading{font-size:12px;color:#aab1b9}
      .matthew-section-dialog input,.matthew-section-dialog select,.matthew-section-dialog button{background:#16181b;color:#eee;border:1px solid #52575e;border-radius:7px;padding:8px;min-width:0;font:inherit;box-sizing:border-box}
      .matthew-section-dialog input[type=color]{height:36px;width:54px;padding:3px}
      .matthew-section-dialog button{cursor:pointer}
      .matthew-section-dialog button:hover{background:#353b42}
      .matthew-section-dialog button.primary{background:#395c81;border-color:#7593b2}
      .matthew-section-dialog .actions{display:flex;gap:8px;justify-content:flex-end;margin-top:18px;flex-wrap:wrap}
      .matthew-section-dialog .add{margin-right:auto}
      .matthew-section-dialog .empty{color:#aab1b9;padding:16px;text-align:center}
      @media(max-width:520px){.matthew-section-dialog .heading,.matthew-section-dialog .section-row{grid-template-columns:minmax(70px,1fr) minmax(70px,1fr) 38px 32px}.matthew-section-dialog input[type=color]{width:38px}}
    `;
    const el = (tag, text, cls) => {
        const e = document.createElement(tag);
        if (text !== undefined) e.textContent = text;
        if (cls) e.className = cls;
        return e;
    };
    const btn = (label, action, cls) => {
        const b = el("button", label, cls);
        b.type = "button";
        b.addEventListener("click", action);
        return b;
    };
    dialog.append(style, el("h2", NAME), el("p", "Choose the widget that comes immediately after each heading. Changes are saved with this node."));
    const heading = el("div", undefined, "heading");
    for (const label of ["Section title", "Insert before", "Color", ""]) heading.append(el("span", label));
    dialog.append(heading);
    const list = el("div");
    dialog.append(list);
    function render() {
        list.replaceChildren();
        if (!draft.length) list.append(el("div", "No sections yet.", "empty"));
        for (const row of draft) {
            const item = el("div", undefined, "section-row");
            const title = el("input");
            title.value = row.title;
            title.maxLength = 100;
            title.setAttribute("aria-label", "Section title");
            title.addEventListener("input", () => { row.title = title.value; });
            const anchor = el("select");
            anchor.setAttribute("aria-label", "Insert before widget");
            const matched = entries.some(e => anchorKey(e) === anchorKey(row));
            if (!matched) {
                const missing = el("option", "Missing: " + row.before);
                missing.value = "-1";
                anchor.append(missing);
            }
            entries.forEach((entry, i) => {
                const opt = el("option", entry.label);
                opt.value = String(i);
                anchor.append(opt);
                if (anchorKey(entry) === anchorKey(row)) anchor.value = String(i);
            });
            if (!matched) anchor.value = "-1";
            anchor.addEventListener("change", () => {
                const e = entries[Number(anchor.value)];
                if (e) { row.before = e.before; row.occurrence = e.occurrence; }
            });
            const color = el("input");
            color.type = "color";
            color.value = row.color;
            color.setAttribute("aria-label", "Section color");
            color.addEventListener("input", () => { row.color = color.value; });
            const remove = btn("×", () => { draft.splice(draft.indexOf(row), 1); render(); });
            remove.title = "Remove section";
            remove.setAttribute("aria-label", "Remove section");
            item.append(title, anchor, color, remove);
            list.append(item);
        }
    }
    render();
    const actions = el("div", undefined, "actions");
    actions.append(
        btn("+ Add section", () => { if (entries.length && draft.length < 100) { draft.push(make()); render(); } }, "add"),
        btn("Cancel", () => dialog.close()),
        btn("Save", () => {
            if (draft.some(s => !s.title.trim())) { alert("Enter a title for every section."); return; }
            const updated = normalize({version: VERSION, sections: draft});
            const graph = node.graph;
            graph?.beforeChange?.();
            try {
                node.properties ||= {};
                if (updated.length || isGenerated(node)) node.properties[KEY] = {version: VERSION, sections: updated};
                else delete node.properties[KEY];
                const retained = foldedIds(node.properties[FOLD_KEY], updated);
                if (retained.size) node.properties[FOLD_KEY] = [...retained];
                else delete node.properties[FOLD_KEY];
                if (state) { state.failed = false; state.hits = []; state.active = []; }
                if (!isVue()) node.arrange?.();
                redraw(node);
            } finally { graph?.afterChange?.(); }
            dialog.close();
        }, "primary")
    );
    dialog.append(actions);
    dialog.addEventListener("close", () => { dialog.remove(); if (openedDialog === dialog) openedDialog = null; });
    document.body.append(dialog);
    dialog.showModal();
    list.querySelector("input")?.focus();
}

function attach(node) {
    if ((!isSubgraph(node) && !isGenerated(node)) || installed.has(node)) return;
    const state = {
        depth: 0, active: [], cache: new Map(), failed: false,
        hidden: new Set(), hits: [], projectionDepth: 0, forceFull: 0,
        foldDisabled: Object.getOwnPropertyDescriptor(node, "widgets")?.configurable === false || !Object.isExtensible(node),
        supported: typeof node.getLayoutWidgets === "function" &&
            typeof node.arrange === "function" && typeof node.drawWidgets === "function",
        warned: false, firstDraw: true
    };
    installed.set(node, state);
    const origMenu = node.getExtraMenuOptions;
    node.getExtraMenuOptions = function(canvas, options, ...args) {
        const result = origMenu?.call(this, canvas, options, ...args);
        const items = Array.isArray(options) ? options : (Array.isArray(result) ? result : null);
        if (items && !isVue()) {
            let picked;
            try {
                const mouse = canvas?.graph_mouse;
                if (mouse) picked = this.getWidgetOnPos?.(mouse[0], mouse[1], true);
            } catch {}
            items.push(null,
                {content: "Matthew: Add Section", callback: () => edit(this, true, picked)},
                {content: "Matthew: Manage Sections", callback: () => edit(this)});
            if (state.supported && !state.foldDisabled && !isVue() && sections(this).length) {
                items.push(
                    {content: "Matthew: Collapse All Sections", callback: () => setFolded(this, new Set(sections(this).map(s => s.id)))},
                    {content: "Matthew: Expand All Sections", callback: () => setFolded(this, new Set())});
            }
        }
        return result;
    };
    if (!state.supported) { warn("Layout hooks unavailable on", node.type); return; }

    const originalLayout = node.getLayoutWidgets;
    node.getLayoutWidgets = function(...args) {
        const real = originalLayout.apply(this, args);
        if (state.projectionDepth && !state.depth && !state.forceFull && Array.isArray(real)) {
            return filterFoldedWidgets(real, state.projectionFull || real, state.hidden);
        }
        if (!state.depth || state.failed || isVue() || this.collapsed || this.flags?.collapsed || !Array.isArray(real)) return real;
        const data = sections(this);
        if (!data.length) { state.active = []; state.hidden.clear(); state.cache.clear(); return real; }
        const augmented = layoutSpacers(this, real, this.widgets, data, state.cache, foldState(this, state));
        state.active = augmented.active;
        state.hidden = augmented.hidden;
        return augmented.widgets;
    };

    // Spacers exist only in the synchronous layout projection.
    // Prompt generation, inputs, serialization and the actual widgets are untouched.
    for (const method of ["measure", "computeSize", "arrange", "_arrangeWidgets"]) {
        const original = node[method];
        if (typeof original !== "function") continue;
        node[method] = function(...args) {
            const outermost = state.depth === 0;
            if (outermost && (!sections(this).length || state.failed || isVue())) {
                state.active = [];
                state.hidden.clear();
                state.hits = [];
                return original.apply(this, args);
            }
            state.depth++;
            try { return original.apply(this, args); }
            catch (err) {
                if (!outermost) throw err;
                state.failed = true;
                state.active = [];
                state.hidden.clear();
                state.hits = [];
                warn("Section layout disabled for this node; retrying native layout.", err);
                return original.apply(this, args);
            } finally { state.depth--; }
        };
    }

    // If a renderer performs a nested serialization, it must see every real
    // widget, even while the canvas is projecting a folded visual list.
    for (const method of ["serialize", "asSerialisable", "toJSON"]) {
        const native = node[method];
        if (typeof native !== "function") continue;
        node[method] = function(...args) {
            state.forceFull++;
            try { return native.apply(this, args); }
            finally { state.forceFull--; }
        };
    }

    const nativeVisible = node.isWidgetVisible;
    if (typeof nativeVisible === "function") {
        node.isWidgetVisible = function(widget, ...args) {
            if (state.projectionDepth && !state.depth && !state.forceFull &&
                !filterFoldedWidgets([widget], state.projectionFull || [], state.hidden).length) return false;
            return nativeVisible.call(this, widget, ...args);
        };
    }

    const nativeHit = node.getWidgetOnPos;
    if (typeof nativeHit === "function") {
        node.getWidgetOnPos = function(...args) {
            return visualCall(this, state, () => nativeHit.apply(this, args));
        };
    }

    const nativeDrawWidgets = node.drawWidgets;
    node.drawWidgets = function(...args) {
        state.hits = [];
        const result = visualCall(this, state, () => nativeDrawWidgets.apply(this, args));
        if (state.failed || isVue() || !state.active.length) return result;
        const ctx = args.find(a => typeof a?.save === "function" && typeof a?.fillText === "function");
        try {
            const count = paintSections(ctx, this, state.active, state.hits, !state.foldDisabled);
            if (!count && !state.warned && ctx && !this.collapsed && !this.flags?.collapsed) {
                state.warned = true;
                warn("No section geometry available yet on", this.title, "– resize the node or reopen the workflow if headings are absent.");
            }
        } catch (err) {
            state.failed = true;
            state.active = [];
            state.hidden.clear();
            state.hits = [];
            warn("Section rendering disabled for this node.", err);
        }
        return result;
    };
}

function hookCanvas() {
    const canvas = app.canvas;
    if (!canvas) return;
    hookPointer(canvas);
    if (patchedCanvases.has(canvas)) return;
    if (typeof canvas.drawNode === "function") {
        const original = canvas.drawNode;
        canvas.drawNode = function(node, ...args) {
            try {
                attach(node);
                const state = installed.get(node);
                if (state?.firstDraw) {
                    state.firstDraw = false;
                    if (sections(node).length && !isVue()) node.arrange?.();
                }
            } catch (err) { warn("Could not attach node", err); }
            return original.call(this, node, ...args);
        };
        patchedCanvases.add(canvas);
    }
}

function safeAttach(node) {
    try { attach(node); } catch (err) { warn("Could not attach node", err); }
}

function scan() {
    hookCanvas();
    const nodes = app.canvas?.graph?._nodes || app.graph?._nodes || [];
    for (const node of nodes) {
        try { attach(node); } catch (err) { warn("Could not attach node", err); }
    }
}

app.registerExtension({
    name: "Matthew.SubgraphOrganizer",
    setup() {
        scan();
        vueSections = createVueSections({
            app, enabled: isVue, sections, eligible: node => isSubgraph(node) || isGenerated(node),
            onToggle: toggleSection, warn
        });
        vueSections.start();
        api.addEventListener("matthew_converter.sections", onGeneratedSections);
        void loadGeneratedDefaults();
        console.info("[" + NAME + "] v0.4.1 loaded (classic + Nodes 2.0 subgrids).");
    },
    // Also fetch after a live re-registration, as a fallback if the event
    // was missed by this browser tab.
    beforeRegisterNodeDef(_nodeType, nodeData) {
        if (!isGenerated({type: nodeData?.name})) return;
        clearTimeout(refreshTimer);
        refreshTimer = setTimeout(() => { void loadGeneratedDefaults(); }, 180);
    },
    getNodeMenuItems(node) {
        if (!isVue() || (!isSubgraph(node) && !isGenerated(node))) return [];
        safeAttach(node);
        const options = [
            {content: "Matthew: Add Section", callback: () => edit(node, true)},
            {content: "Matthew: Manage Sections", callback: () => edit(node)}
        ];
        if (sections(node).length) options.push(
            {content: "Matthew: Collapse All Sections", callback: () => setFolded(node, new Set(sections(node).map(s => s.id)))},
            {content: "Matthew: Expand All Sections", callback: () => setFolded(node, new Set())});
        return options;
    },
    nodeCreated(node) { safeAttach(node); vueSections?.schedule(); },
    loadedGraphNode(node) { safeAttach(node); },
    afterConfigureGraph() { scan(); vueSections?.schedule(); }
});
