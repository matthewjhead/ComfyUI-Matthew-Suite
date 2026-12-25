import test from "node:test";
import assert from "node:assert/strict";
import {planRows} from "../js/vue_sections.mjs";
import {FOLD_KEY} from "../js/sections.mjs";

const row = name => ({dataset:{widgetName:name}});
const section = (id,before,occurrence=0) => ({id,before,occurrence,title:id,color:"#aabbcc"});
const widget = (name,type="number") => ({name,type,value:42});

test("Vue sections map by real widget names, not widget indices", () => {
    const rows = ["switch","mode.megapixels","sampler_name","scheduler","noise_seed","predictor"].map(row);
    const node = {widgets:[widget("switch","toggle"),widget("mode.megapixels"),widget("sampler_name","combo"),widget("scheduler","combo"),widget("noise_seed"),widget("predictor","combo")], properties:{[FOLD_KEY]:["upscale","veda"]}};
    const before = JSON.stringify(node);
    const result = planRows(node, rows, [section("upscale","switch"),section("sampler","sampler_name"),section("veda","predictor")]);
    assert.deepEqual(result.headers.map(h=>h.section.id),["upscale","sampler","veda"]);
    assert.deepEqual([...result.hidden], [rows[0],rows[1],rows[5]]);
    assert.equal(JSON.stringify(node),before);
});

test("Missing or ambiguous duplicate rows never fold the wrong widget", () => {
    const rows = ["a","b","c","d"].map(row);
    const node = {widgets:[widget("a"),widget("b"),widget("b"),widget("c"),widget("d")],properties:{[FOLD_KEY]:["first","duplicate"]}};
    const result = planRows(node, rows, [section("first","a"),section("duplicate","b",1)]);
    assert.deepEqual(result.headers.map(h=>h.section.id),["first"]);
    assert.deepEqual([...result.hidden],[rows[0]]);
});

test("Connected widget sockets disable decoration; ordinary input links do not", () => {
    const rows = ["steps","cfg"].map(row);
    const node = {widgets:[widget("steps"),widget("cfg")],inputs:[{name:"model",link:7}],properties:{[FOLD_KEY]:["s"]}};
    assert.equal(planRows(node, rows,[section("s","steps")]).hidden.size,2);
    node.inputs.push({name:"parameter",widget:{name:"cfg"},link:8});
    const result = planRows(node, rows,[section("s","steps")]);
    assert.equal(result.headers.length,0);
    assert.equal(result.hidden.size,0);
    assert.ok(result.linkedWidget);
});

test("Native custom and multiline widgets remain visible", () => {
    const rows = ["steps","preview","text","cfg"].map(row);
    const node = {widgets:[widget("steps"),widget("preview","custom"),{...widget("text","text"),options:{multiline:true}},widget("cfg")],properties:{[FOLD_KEY]:["s"]}};
    const result = planRows(node, rows,[section("s","steps")]);
    assert.deepEqual([...result.hidden],[rows[0],rows[3]]);
});

import {createVueSections, rowTargets} from "../js/vue_sections.mjs";
class Element {
    constructor(tag="div") {
        this.tagName=tag; this.dataset={}; this.style={}; this.children=[]; this.parentElement=null;
        this.className=""; this.textContent=""; this.events={}; this.attrs={};
        this.classList={contains:c=>this.className.split(" ").includes(c),add:c=>{if(!this.classList.contains(c)) this.className+=" "+c;},remove:c=>{this.className=this.className.split(" ").filter(x=>x!==c).join(" ");}};
    }
    get firstElementChild(){return this.children[0]||null;}
    get nextElementSibling(){return this.parentElement?.children[this.parentElement.children.indexOf(this)+1]||null;}
    append(...children){for(const c of children)this.insertBefore(c,null);}
    insertBefore(child,before){child.remove();let i=before==null?this.children.length:this.children.indexOf(before);assert.ok(i>=0);this.children.splice(i,0,child);child.parentElement=this;}
    remove(){if(this.parentElement){let p=this.parentElement;p.children.splice(p.children.indexOf(this),1);this.parentElement=null;}}
    matches(s){return (s.startsWith(".lg-node[")&&this.classList.contains("lg-node")&&"nodeId" in this.dataset)||(s.startsWith(".lg-node-widgets[")&&this.classList.contains("lg-node-widgets")&&"widgetsGridNodeId" in this.dataset)||(s.startsWith(".lg-node-widget[")&&this.classList.contains("lg-node-widget")&&"widgetName" in this.dataset);}
    closest(s){return this.matches(s)?this:this.parentElement?.closest(s)||null;}
    querySelectorAll(s){return this.children.flatMap(e=>[...(e.matches(s)?[e]:[]),...e.querySelectorAll(s)]);}
    querySelector(s){return this.querySelectorAll(s)[0]||null;}
    setAttribute(k,v){this.attrs[k]=v;}
    removeAttribute(k){delete this.attrs[k];}
    addEventListener(type,fn){this.events[type]=fn;}
    click(){this.events.click?.({stopPropagation(){},preventDefault(){}});}
}

test("DOM adapter is idempotent and restores rows across renderer changes and Vue remounts", () => {
    const body=new Element("body"), root=new Element(), grid=new Element();
    root.className="lg-node"; root.dataset.nodeId="386";
    grid.className="lg-node-widgets"; grid.dataset.widgetsGridNodeId="386";
    body.append(root); root.append(grid);
    const names=["switch","mode.megapixels","sampler_name","predictor"];
    const newRow=name=>{const el=new Element();el.className="lg-node-widget";el.dataset.widgetName=name;return el;};
    for(const name of names) grid.append(newRow(name));
    const node={id:386,widgets:names.map(n=>widget(n)),properties:{}};
    const sections=[section("up","switch"),section("sa","sampler_name"),section("ve","predictor")];
    let enabled=true;
    const doc={querySelectorAll:s=>body.querySelectorAll(s),createElement:t=>new Element(t)};
    const app={canvas:{graph:{getNodeById:id=>String(id)==="386"?node:null}}};
    const adapter=createVueSections({app,doc,enabled:()=>enabled,eligible:()=>true,sections:()=>sections,
        onToggle:(n,id)=>{n.properties[FOLD_KEY]=n.properties[FOLD_KEY]?.includes(id)?[]:[id];adapter.scan();}});
    const heads=()=>grid.children.filter(e=>e.classList.contains("matthew-vue-section"));
    const hidden=()=>grid.children.filter(e=>e.classList.contains("matthew-vue-section-hidden"));
    adapter.scan(); assert.equal(heads().length,3);
    const first=heads()[0];
    adapter.scan(); assert.equal(heads()[0],first); assert.equal(grid.children.length,7);
    first.click(); assert.equal(hidden().length,2); assert.equal(first.attrs["aria-expanded"],"false");
    // Simulate Vue remounting only one widget and removing a heading.
    const old=hidden()[0], replacement=newRow("switch"), next=old.nextElementSibling;
    old.remove(); grid.insertBefore(replacement,next); first.remove();
    adapter.scan(); assert.equal(heads().length,3); assert.ok(hidden().includes(replacement));
    assert.ok(!old.classList.contains("matthew-vue-section-hidden"));
    enabled=false; adapter.scan(); assert.equal(heads().length,0); assert.equal(hidden().length,0);
    enabled=true; adapter.scan(); assert.equal(heads().length,3); assert.equal(hidden().length,2);
    heads()[0].click(); assert.equal(hidden().length,0);
    node.inputs=[{name:"switch",link:7}]; adapter.scan(); assert.equal(heads().length,0);
    assert.deepEqual(node.widgets.map(w=>w.value),[42,42,42,42]);
});

const SUBGRID="col-span-full grid grid-cols-subgrid grid-rows-subgrid";
function makeWrappedFixture(shared=false) {
    const body=new Element("body"), root=new Element(), grid=new Element();
    root.className="lg-node"; root.dataset.nodeId="386";
    grid.className="lg-node-widgets"; grid.dataset.widgetsGridNodeId="386";
    body.append(root); root.append(grid);
    const names=["switch","mode.megapixels","enable_temporal_chunking","force_unload","precision","sampler_name","scheduler","noise_seed","predictor","generated_sparsity","reference_sparsity"];
    const rows=[], wrappers=[];
    const wrap=()=>{const el=new Element();el.className=SUBGRID;grid.append(el);return el;};
    const common=shared?wrap():null;
    for(const name of names) {
        const row=new Element(); row.className="group lg-node-widget"; row.dataset.widgetName=name;
        const wrapper=common||wrap(); wrapper.append(row); rows.push(row); wrappers.push(wrapper);
    }
    const node={id:386,widgets:names.map(n=>widget(n)),properties:{},inputs:[
        {name:"model",link:659},{name:"conditioning",link:660},{name:"latent_image",link:661},{name:"vae",link:662},{name:"vae_1",link:663},
        ...names.map(name=>({name,link:null,widget:{name}}))
    ]};
    const sections=[section("up","switch"),section("sa","sampler_name"),section("ve","predictor")];
    const doc={querySelectorAll:s=>body.querySelectorAll(s),createElement:t=>new Element(t)};
    const app={canvas:{graph:{getNodeById:id=>String(id)==="386"?node:null}}};
    let enabled=true;
    const adapter=createVueSections({app,doc,enabled:()=>enabled,eligible:()=>true,sections:()=>sections,
        onToggle:(n,id)=>{n.properties[FOLD_KEY]=n.properties[FOLD_KEY]?.includes(id)?[]:[id];adapter.scan();}});
    return {grid,rows,wrappers,node,adapter,disable:()=>{enabled=false;adapter.scan();}};
}
test("Reported Nodes 2.0 row subgrids: place headings before wrappers and fold complete rows",()=>{
    const f=makeWrappedFixture();
    f.adapter.scan();
    const heads=f.grid.children.filter(e=>e.classList.contains("matthew-vue-section"));
    assert.equal(heads.length,3);
    assert.deepEqual(heads.map(h=>h.nextElementSibling),[f.wrappers[0],f.wrappers[5],f.wrappers[8]]);
    heads[0].click();
    assert.deepEqual(f.wrappers.filter(e=>e.classList.contains("matthew-vue-section-hidden")),f.wrappers.slice(0,5));
    assert.deepEqual(f.rows.map(e=>e.parentElement),f.wrappers);
    assert.equal(f.rows.some(e=>e.classList.contains("matthew-vue-section-hidden")),false);
    f.adapter.scan(); assert.equal(f.grid.children.length,14);
    f.disable();
    assert.equal(f.grid.children.length,11);
    assert.equal(f.wrappers.some(e=>e.classList.contains("matthew-vue-section-hidden")),false);
});
test("Shared subgrid: place headings directly before its rows without hiding entire shared wrapper",()=>{
    const f=makeWrappedFixture(true);
    f.adapter.scan();
    const wrapper=f.wrappers[0], heads=wrapper.children.filter(e=>e.classList.contains("matthew-vue-section"));
    assert.equal(heads.length,3);
    assert.deepEqual(heads.map(h=>h.nextElementSibling),[f.rows[0],f.rows[5],f.rows[8]]);
    heads[1].click();
    assert.equal(wrapper.classList.contains("matthew-vue-section-hidden"),false);
    assert.deepEqual(f.rows.filter(e=>e.classList.contains("matthew-vue-section-hidden")),f.rows.slice(5,8));
    f.disable();
    assert.equal(wrapper.children.length,11);
    assert.equal(f.rows.some(e=>e.classList.contains("matthew-vue-section-hidden")),false);
});
test("Unknown wrapper structure remains fail-closed",()=>{
    const f=makeWrappedFixture();
    f.wrappers[2].className="some-unknown-wrapper";
    assert.equal(rowTargets(f.grid,f.rows),null);
    f.adapter.scan();
    assert.equal(f.grid.children.length,11);
});
test("Wrapped widget DOM remount restores detached folded wrapper and new header position",()=>{
    const f=makeWrappedFixture();
    f.adapter.scan();
    const first=f.grid.children[0]; first.click();
    const previous=f.wrappers[0], next=previous.nextElementSibling;
    const replacement=new Element(); replacement.className=SUBGRID;
    const row=new Element(); row.className="lg-node-widget"; row.dataset.widgetName="switch";
    replacement.append(row); previous.remove(); f.grid.insertBefore(replacement,next);
    f.adapter.scan();
    assert.ok(!previous.classList.contains("matthew-vue-section-hidden"));
    assert.ok(replacement.classList.contains("matthew-vue-section-hidden"));
    assert.equal(first.nextElementSibling,replacement);
});
