import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { KEY, FOLD_KEY, VERSION, HEIGHT, DEFAULT_COLOR, normalize, widgetEntries, layoutSpacers, paintSections, foldedIds, withWidgetProjection, sectionHit } from "../js/sections.mjs";

const section = (id, before, occurrence = 0, title = "Sampler") => ({id, title, before, occurrence, color: "#aabbcc"});

test("normalization round-trips valid metadata and rejects duplicates", () => {
    const input = {version: VERSION, sections: [section("a", "steps"), section("a", "cfg"), {...section("b", "cfg"), color: "red"}, {...section("c", "cfg"), occurrence: -1}]};
    const result = normalize(JSON.parse(JSON.stringify(input)));
    assert.deepEqual(result, [section("a", "steps"), {...section("b", "cfg"), color: DEFAULT_COLOR}]);
    assert.deepEqual(normalize({version: 999, sections: input.sections}), []);
});

test("anchors use names and duplicate occurrences; actual widgets remain untouched", () => {
    const actual = Object.freeze([{name: "seed", value: 17}, {name: "steps", value: 4}, {name: "steps", value: 3}]);
    const before = JSON.stringify(actual);
    const entries = widgetEntries(actual);
    assert.deepEqual(entries.map(e => e.occurrence), [0, 0, 1]);
    const result = layoutSpacers({}, actual, actual, [section("1", "seed"), section("2", "steps", 1)], new Map());
    assert.deepEqual(result.widgets.map(w => w.name), ["__matthew_layout_1", "seed", "steps", "__matthew_layout_2", "steps"]);
    assert.equal(result.widgets[1], actual[0]);
    assert.equal(result.widgets[4], actual[2]);
    assert.equal(JSON.stringify(actual), before);
    assert.ok(result.active.every(w => w.serialize === false && w.options.serialize === false));
});

test("removed and hidden anchor does not create orphan spacer", () => {
    const actual = [{name: "cfg"}, {name: "steps", hidden: true}];
    const result = layoutSpacers({}, [actual[0]], actual, [section("1", "steps"), section("2", "removed")], new Map());
    assert.deepEqual(result.widgets, [actual[0]]);
    assert.equal(result.active.length, 0);
});

test("stable spacers and multiple sections anchored to a widget", () => {
    const actual = [{name: "steps"}];
    const cache = new Map();
    const rows = [section("1", "steps"), section("2", "steps")];
    const a = layoutSpacers({}, actual, actual, rows, cache);
    const b = layoutSpacers({}, actual, actual, rows.slice(1), cache);
    assert.equal(a.active[1], b.active[0]);
    assert.equal(cache.size, 1);
    assert.equal(a.active[0].computeLayoutSize().maxHeight, HEIGHT);
});

function canvasMock() {
    const painted = [];
    const ctx = {
        globalAlpha: 1, save() {}, restore() {}, measureText: text => ({width: text.length * 6}),
        beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
        fillText(text, x, y) { painted.push({text, x, y}); }
    };
    return {ctx, painted};
}

test("draw only if layout reserved a clear region", () => {
    const {ctx, painted} = canvasMock();
    const node = {size: [240, 150]};
    const active = [{y: 30, computedHeight: HEIGHT, anchor: {y: 58}, section: section("1", "cfg")}];
    assert.equal(paintSections(ctx, node, active), 1);
    assert.deepEqual(painted, [{text: "Sampler", x: 120, y: 42}]);
    active[0].anchor.y = 31;
    assert.equal(paintSections(ctx, node, active), 0);
    assert.equal(paintSections(ctx, {...node, collapsed: true}, active), 0);
});

let extension;
const events = new Map();
let initialDefaults = {};
globalThis.__matthewTestApi = {addEventListener(name, fn) {events.set(name, fn);}, async fetchApi() {return {ok:true, json:async()=>initialDefaults};}};
globalThis.__matthewTestApp = {
    canvas: {drawNode(node, ctx) {node.arrange(); node.drawWidgets(ctx);}},
    registerExtension(e) {extension = e;}
};
const file = new URL("../js/organizer.js", import.meta.url);
const helper = new URL("../js/sections.mjs", import.meta.url).href;
const source = (await readFile(file, "utf8"))
    .replace('import { app } from "../../scripts/app.js";', "const app = globalThis.__matthewTestApp;")
    .replace('import { api } from "../../scripts/api.js";', "const api = globalThis.__matthewTestApi;")
    .replace('"./sections.mjs"', JSON.stringify(helper))
    .replace('"./vue_sections.mjs"', JSON.stringify(new URL("../js/vue_sections.mjs", import.meta.url).href));
await import("data:text/javascript;base64," + Buffer.from(source).toString("base64"));

function fakeNode(fail = false) {
    const native = Object.freeze([{name:"steps", value:4, y:0}, {name:"cfg", value:1, y:0}]);
    return {
        title: "Test subgraph", isSubgraphNode: () => true,
        size: [220, 200], properties: {[KEY]: {version:VERSION, sections:[section("a","cfg")]}},
        get widgets() { return [...native]; },
        getLayoutWidgets() {return [...native];},
        computeSize() {return [220, this.getLayoutWidgets().length * 24];},
        arrange() {
            const widgets = this.getLayoutWidgets();
            if (fail && widgets.length > native.length) throw Error("unsupported layout");
            let y = 30;
            for (const w of widgets) {
                w.y = y;
                y += w.computedHeight || 24;
            }
        },
        drawWidgets() {},
        getExtraMenuOptions(_canvas, options) {options.push({content:"Original"}); return [];}
    };
}

test("extension scopes spacers to layout calls; native serialization stays intact", () => {
    const n = fakeNode();
    const {ctx, painted} = canvasMock();
    extension.nodeCreated(n);
    assert.deepEqual(n.computeSize(), [220,72]);
    assert.equal(n.getLayoutWidgets().length,2);
    n.arrange(); n.drawWidgets(ctx);
    assert.equal(n.widgets.length,2);
    assert.deepEqual(n.widgets.map(w=>w.value), [4,1]);
    assert.equal(n.widgets[1].y,78);
    assert.equal(painted.length,1);
    assert.equal(JSON.parse(JSON.stringify(n.properties))[KEY].sections[0].before,"cfg");
    const menu = [];
    n.getExtraMenuOptions({},menu);
    assert.equal(menu[0].content,"Original");
    assert.ok(menu.some(x=>x?.content==="Matthew: Add Section"));
    extension.nodeCreated(n); // Idempotent
    const menu2 = [];
    n.getExtraMenuOptions({},menu2);
    assert.equal(menu2.filter(x=>x?.content==="Matthew: Add Section").length,1);
    delete n.properties[KEY];
    n.arrange();
    assert.equal(n.widgets[1].y,54);
});

test("unsupported layout falls back to native widget placement", () => {
    const n = fakeNode(true);
    extension.nodeCreated(n);
    assert.doesNotThrow(()=>n.arrange());
    assert.equal(n.widgets[1].y,54);
    assert.deepEqual(n.computeSize(),[220,48]);
    assert.equal(n.getLayoutWidgets().length,2);
});

test("Vue mode and ordinary nodes remain unmodified", () => {
    const n = fakeNode();
    globalThis.LiteGraph = {vueNodesMode:true};
    extension.nodeCreated(n); n.arrange();
    assert.equal(n.widgets[1].y,54);
    delete globalThis.LiteGraph;
    const standard = fakeNode();
    standard.isSubgraphNode = () => false;
    const menu = [];
    extension.nodeCreated(standard);
    standard.getExtraMenuOptions({},menu);
    assert.equal(menu.length,1);
});

test("generated node inherits persisted and live section defaults; explicit overrides win", async () => {
    const id = "MatthewGenerated_test";
    initialDefaults = {[id]: {version:VERSION, sections:[section("persisted","cfg")]}};
    extension.setup();
    await new Promise(resolve=>setImmediate(resolve));
    const n = fakeNode();
    n.isSubgraphNode = () => false;
    n.type = id;
    n.properties = {};
    extension.nodeCreated(n);
    const a=canvasMock();
    n.arrange(); n.drawWidgets(a.ctx);
    assert.deepEqual(a.painted.map(p=>p.text),["Sampler"]);
    assert.equal(n.widgets.length,2);
    // Conversion overwrite, delivered over the existing ComfyUI socket.
    events.get("matthew_converter.sections")({detail:{id,data:{version:VERSION,sections:[section("updated","steps",0,"Updated")]}}});
    const b=canvasMock();
    n.arrange(); n.drawWidgets(b.ctx);
    assert.deepEqual(b.painted.map(p=>p.text),["Updated"]);
    assert.equal(n.widgets[0].y,54);
    // Empty metadata explicitly hides the type defaults for this instance.
    n.properties[KEY]={version:VERSION,sections:[]};
    const c=canvasMock();
    n.arrange(); n.drawWidgets(c.ctx);
    assert.equal(c.painted.length,0);
    assert.equal(n.widgets[0].y,30);
    n.properties[KEY]={version:VERSION,sections:[section("manual","cfg",0,"Manual")]};
    const d=canvasMock();
    n.arrange(); n.drawWidgets(d.ctx);
    assert.deepEqual(d.painted.map(p=>p.text),["Manual"]);
    delete n.properties[KEY];
    events.get("matthew_converter.sections")({detail:{id,data:{version:VERSION,sections:[]}}});
    const e=canvasMock();
    n.arrange(); n.drawWidgets(e.ctx);
    assert.equal(e.painted.length,0);
});

test("folding hides only standard rows between section anchors, preserves linked and DOM widgets", () => {
    const actual = Object.freeze([
        {name:"before",type:"number",value:7},
        {name:"steps",type:"number",value:4},
        {name:"cfg",type:"slider",value:1},
        {name:"linked",type:"number",value:9},
        {name:"text",type:"string",value:"prompt",element:{}},
        {name:"custom",type:"custom",value:15},
        {name:"upscale",type:"toggle",value:true},
        {name:"mp",type:"number",value:1}
    ]);
    const node={inputs:[{name:"linked",link:42}]};
    const sections=[section("1","steps"),section("2","upscale")];
    const layout=layoutSpacers(node,actual,actual,sections,new Map(),new Set(["1"]));
    assert.deepEqual(layout.widgets.map(w=>w.name),["before","__matthew_layout_1","linked","text","custom","__matthew_layout_2","upscale","mp"]);
    assert.deepEqual([...layout.hidden].map(w=>w.name),["steps","cfg"]);
    assert.equal(layout.active[0].hiddenCount,2);
    assert.equal(actual.length,8);
    assert.equal(actual[1].value,4);
    assert.deepEqual([...foldedIds(["1","invalid",42,"1"],sections)],["1"]);
});

test("folded header has a hit area despite hidden anchor's stale coordinates", () => {
    const {ctx,painted}=canvasMock();
    const node={size:[240,100]};
    const hits=[];
    const active=[{y:30,computedHeight:HEIGHT,anchor:{y:0},section:section("1","cfg"),collapsed:true,foldable:2}];
    assert.equal(paintSections(ctx,node,active,hits),1);
    assert.equal(painted[0].text,"▸ Sampler");
    assert.equal(sectionHit(hits,120,42)?.id,"1");
    assert.equal(sectionHit(hits,120,55),null);
});

test("visual projections restore the exact descriptor on success and exception", () => {
    const widgets=[{name:"seed",value:13},{name:"steps",value:4}];
    const base={get widgets(){return widgets;}};
    const node=Object.create(base);
    const state={hidden:new Set([widgets[1]]),depth:0,forceFull:0,projectionDepth:0};
    withWidgetProjection(node,state,()=>{
        assert.deepEqual(node.widgets,[widgets[0]]);
        state.depth++;
        assert.equal(node.widgets,widgets);
        state.depth--;
        state.forceFull++;
        assert.equal(node.widgets,widgets);
        state.forceFull--;
    });
    assert.equal(node.widgets,widgets);
    assert.equal(Object.hasOwn(node,"widgets"),false);
    assert.throws(()=>withWidgetProjection(node,state,()=>{throw Error("test");}),/test/);
    assert.equal(node.widgets,widgets);
    assert.equal(state.projectionDepth,0);
    const ownNode={widgets};
    const descriptor=Object.getOwnPropertyDescriptor(ownNode,"widgets");
    withWidgetProjection(ownNode,state,()=>assert.deepEqual(ownNode.widgets,[widgets[0]]));
    assert.deepEqual(Object.getOwnPropertyDescriptor(ownNode,"widgets"),descriptor);
});

function foldingNode() {
    const native=Object.freeze([
        {name:"seed",type:"number",value:19,y:0,computedHeight:24},
        {name:"steps",type:"number",value:4,y:0,computedHeight:24},
        {name:"cfg",type:"number",value:1,y:0,computedHeight:24},
        {name:"upscale",type:"toggle",value:true,y:0,computedHeight:24},
        {name:"mp",type:"number",value:1,y:0,computedHeight:24}
    ]);
    return {
        title:"Folding test",isSubgraphNode:()=>true,pos:[100,100],
        size:[220,198],
        properties:{[KEY]:{version:VERSION,sections:[section("sample","steps"),section("upscale","upscale",0,"Upscaler")]}},
        get widgets(){return [...native];},
        getLayoutWidgets(){return [...this.widgets];},
        computeSize(){return [220,30+this.getLayoutWidgets().length*24];},
        setSize(size){this.size=size;},
        arrange(){let y=30; for(const w of this.getLayoutWidgets()){w.y=y;y+=w.computedHeight||24;}},
        serialize(){return {values:this.widgets.map(w=>w.value),properties:this.properties};},
        drawWidgets(){this.drawn=this.widgets.map(w=>w.name);this.duringDraw=this.serialize().values;},
        getWidgetOnPos(x,y){return this.widgets.find(w=>y>=w.y&&y<w.y+24);},
        getExtraMenuOptions(_,items){items.push({content:"Original"});return [];}
    };
}

test("collapse all and expand all resize, preserve widget values, and filter draw/hit only", () => {
    const node=foldingNode();
    extension.nodeCreated(node);
    const menu=[];
    node.getExtraMenuOptions({},menu);
    node.arrange();
    const before=node.serialize().values;
    menu.find(m=>m?.content==="Matthew: Collapse All Sections").callback();
    assert.deepEqual(node.properties[FOLD_KEY],["sample","upscale"]);
    assert.equal(node.size[1],102);
    assert.equal(node.widgets.length,5);
    const {ctx,painted}=canvasMock();
    node.drawWidgets(ctx);
    assert.deepEqual(node.drawn,["seed"]);
    assert.deepEqual(node.duringDraw,before);
    assert.deepEqual(painted.map(p=>p.text),["▸ Sampler","▸ Upscaler"]);
    assert.equal(node.getWidgetOnPos(10,78),undefined);
    assert.equal(node.widgets.length,5);
    assert.deepEqual(node.serialize().values,before);
    menu.find(m=>m?.content==="Matthew: Expand All Sections").callback();
    assert.equal(node.size[1],198);
    assert.equal(Object.hasOwn(node.properties,FOLD_KEY),false);
    node.drawWidgets(ctx);
    assert.deepEqual(node.drawn,["seed","steps","cfg","upscale","mp"]);
    assert.deepEqual(node.serialize().values,before);
});

test("clicking painted header toggles just that group, including after reload", () => {
    const app=globalThis.__matthewTestApp;
    const element={};
    const listeners=new Map();
    globalThis.document={addEventListener(name,fn){listeners.set(name,fn);}};
    const node=foldingNode();
    app.canvas.canvas=element;
    app.canvas.graph={_nodes:[node],getNodeOnPos:()=>node};
    app.canvas.convertEventToCanvasOffset=e=>[e.clientX,e.clientY];
    extension.afterConfigureGraph();
    const {ctx}=canvasMock();
    app.canvas.drawNode(node,ctx);
    let consumed=false;
    const event={target:element,button:0,pointerId:1,clientX:200,clientY:100+54+12,preventDefault(){},stopImmediatePropagation(){consumed=true;}};
    listeners.get("pointerdown")(event);
    assert.equal(consumed,true);
    assert.deepEqual(node.properties[FOLD_KEY],["sample"]);
    assert.equal(node.size[1],150);
    listeners.get("pointerup")(event);
    node.arrange();node.drawWidgets(ctx);
    assert.deepEqual(node.drawn,["seed","upscale","mp"]);
    const serialized=JSON.parse(JSON.stringify(node.serialize()));
    const restored=foldingNode();
    restored.properties=serialized.properties;
    restored.size=[...node.size];
    extension.loadedGraphNode(restored);
    restored.arrange(); restored.drawWidgets(ctx);
    assert.deepEqual(restored.drawn,["seed","upscale","mp"]);
    assert.deepEqual(restored.serialize().values,serialized.values);
    delete globalThis.document;
    delete app.canvas.graph;
});

test("generated-node folding is per instance, independent from template and metadata", () => {
    const id="MatthewGenerated_fold";
    events.get("matthew_converter.sections")({detail:{id,data:{version:VERSION,sections:[section("sample","steps")]}}});
    const a=foldingNode(),b=foldingNode();
    for(const n of [a,b]) {n.isSubgraphNode=()=>false;n.type=id;n.properties={};extension.nodeCreated(n);n.arrange();}
    const menu=[]; a.getExtraMenuOptions({},menu);
    menu.find(m=>m?.content==="Matthew: Collapse All Sections").callback();
    assert.deepEqual(a.properties[FOLD_KEY],["sample"]);
    assert.equal(a.properties[KEY],undefined);
    const {ctx}=canvasMock();
    a.arrange();a.drawWidgets(ctx);
    b.arrange();b.drawWidgets(ctx);
    assert.deepEqual(a.drawn,["seed"]);
    assert.deepEqual(b.drawn,["seed","steps","cfg","upscale","mp"]);
});
