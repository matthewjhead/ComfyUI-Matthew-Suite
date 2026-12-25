/* Run with Node + Playwright + Chromium; this is a representative DOM fixture,
   not a real ComfyUI session. No network access or external workspace needed. */
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
const jsDir = path.resolve(__dirname, "../js");
const html = `<!DOCTYPE html><html><head><style>
.lg-node {width:380px;background:#282828;color:white;padding:8px}
.lg-node-widgets{display:grid;grid-template-columns:min-content minmax(0,1fr);gap:4px}
.grid-rows-subgrid{grid-column:1/-1;display:grid;grid-template-columns:subgrid;grid-template-rows:subgrid}
.lg-node-widget{grid-column:1/-1;display:grid;grid-template-columns:subgrid;height:24px}
</style></head><body>
<div class="lg-node" data-node-id="386"><div class="lg-node-widgets" data-widgets-grid-node-id="386"></div></div>
<script type="module">
import {createVueSections} from "/vue_sections.mjs";
let enabled=true;
const names=["switch","mode.megapixels","enable_temporal_chunking","force_unload","precision","sampler_name","scheduler","noise_seed","predictor","generated_sparsity","reference_sparsity"];
const sections=[{id:"up",before:"switch",title:"UPSCALER",color:"#aabbcc",occurrence:0},{id:"sa",before:"sampler_name",title:"SAMPLER",color:"#00ff00",occurrence:0},{id:"ve",before:"predictor",title:"VEDA",color:"#ffff00",occurrence:0}];
const FOLD="matthew.organizer.folded";
let grid=document.querySelector(".lg-node-widgets");
let widgets=names.map(name=>({name,type:"number",value:123}));
function newRow(name){const row=document.createElement("div");row.className="lg-node-widget";row.dataset.widgetName=name;row.textContent=name;return row;}
for(const name of names){const wrapper=document.createElement('div');wrapper.className='col-span-full grid grid-cols-subgrid grid-rows-subgrid';wrapper.append(newRow(name));grid.append(wrapper);}
const node={id:386,widgets,properties:{},inputs:[{name:"model",link:1}]};
const app={canvas:{graph:{getNodeById:id=>String(id)==="386"?node:null}}};
const adapter=createVueSections({app,enabled:()=>enabled,eligible:()=>true,sections:()=>sections,onToggle:(n,id)=>{let folded=new Set(n.properties[FOLD]||[]);folded.has(id)?folded.delete(id):folded.add(id);n.properties[FOLD]=[...folded];adapter.schedule();}});
adapter.start();
window.fixture={adapter,node,names,sections,grid,newRow,disable:()=>{enabled=false;adapter.schedule()},enable:()=>{enabled=true;adapter.schedule()}};
</script></body></html>`;
(async()=>{
const server=http.createServer((req,res)=>{
 if(req.url==="/"){res.setHeader("Content-Type","text/html");return res.end(html);}
 const file=path.join(jsDir,path.basename(req.url));
 if(!file.endsWith(".mjs")||!fs.existsSync(file)){res.statusCode=404;return res.end();}
 res.setHeader("Content-Type","application/javascript");res.end(fs.readFileSync(file));
});
await new Promise(r=>server.listen(0,"127.0.0.1",r));
let browser;
try{
 browser=await chromium.launch({executablePath:process.env.CHROMIUM || "/usr/bin/chromium",headless:true,args:["--no-sandbox"]});
 const page=await browser.newPage(); const errors=[];
 page.on("pageerror",err=>errors.push(String(err)));
 await page.goto("http://127.0.0.1:"+server.address().port);
 await page.waitForFunction(()=>document.querySelectorAll(".matthew-vue-section").length===3);
 const headers=page.locator(".matthew-vue-section");
 assert.deepEqual(await headers.allTextContents(),["▾ UPSCALER","▾ SAMPLER","▾ VEDA"]);
 const h0=await page.locator(".lg-node").evaluate(e=>e.offsetHeight);
 await headers.nth(0).click();
 await page.waitForFunction(()=>document.querySelectorAll(".matthew-vue-section-hidden").length===5);
 const h1=await page.locator(".lg-node").evaluate(e=>e.offsetHeight);
 assert.ok(h1<h0);
 assert.equal(await page.locator("[data-widget-name='sampler_name']").isVisible(),true);
 assert.equal(await page.locator("[data-widget-name='switch']").isVisible(),false);
 assert.equal(await headers.nth(0).getAttribute("aria-expanded"),"false");
 // Vue replaces a real widget row and removes injected headers.
 await page.evaluate(()=>{let f=window.fixture;f.grid.querySelector("[data-widget-name='switch']").replaceWith(f.newRow("switch")); f.grid.querySelector(".matthew-vue-section").remove();});
 await page.waitForFunction(()=>document.querySelectorAll(".matthew-vue-section").length===3&&document.querySelectorAll(".matthew-vue-section-hidden").length===5);
 await headers.nth(0).click();
 await page.waitForFunction(()=>!document.querySelector(".matthew-vue-section-hidden"));
 assert.equal(await page.locator(".lg-node").evaluate(e=>e.offsetHeight),h0);
 // Change renderer and return; no duplicate headings or stranded classes.
 await page.evaluate(()=>window.fixture.disable());
 await page.waitForFunction(()=>!document.querySelector(".matthew-vue-section"));
 await page.evaluate(()=>window.fixture.enable());
 await page.waitForFunction(()=>document.querySelectorAll(".matthew-vue-section").length===3);
 // Connected widget protects native wire layout.
 await page.evaluate(()=>{window.fixture.node.inputs.push({name:"switch",link:2});window.fixture.adapter.schedule();});
 await page.waitForFunction(()=>!document.querySelector(".matthew-vue-section"));
 assert.equal(await page.locator(".lg-node-widget").count(),11);
 assert.equal(await page.evaluate(()=>window.fixture.node.widgets.every(w=>w.value===123)),true);
 assert.deepEqual(errors,[]);
 console.log("Chromium fixture passed: headers, folding, natural grid height, re-render, renderer switch, link protection and values.");
}finally{await browser?.close();server.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
