import { app } from '../../../scripts/app.js';
import { api } from '../../../scripts/api.js';
const patched = new WeakMap();
function patch(node) {
  if (!node || typeof node.getExtraMenuOptions !== 'function') return;
  if (patched.get(node) === node.getExtraMenuOptions) return;
  const original = node.getExtraMenuOptions;
  const wrapper = function(canvas, options) {
    const result = original.apply(this, arguments);
    const node = this;
    const nodeId = String(node.id);
    const workflow = app.graph.serialize();
    const sub = workflow.definitions?.subgraphs?.find(s => s.id === node.type);
    if (sub && Array.isArray(options) && !options.some(o => o?.content === 'Matthew - Convert to Custom Node')) {
      options.push(null, {content:'Matthew - Convert to Custom Node', callback: async () => {
       try {
         const title = window.prompt('New custom node name', 'Matthew '+(sub.name || 'Custom Node'));
         if (!title?.trim()) return;
         const current = app.graph.serialize();
         const instance = current.nodes.find(n => String(n.id) === nodeId && n.type === node.type);
         if (!instance) {
           console.warn('[Matthew] Instance lookup failed', {nodeId, type: node.type, nodes: current.nodes.map(n => ({id:n.id,type:n.type}))});
           throw new Error('Subgraph instance not found; see browser console');
         }
         // Current frontend may omit named values; recover exposed widgets by order.
         instance.widgets_values_named ||= {};
         const widgets = sub.inputs.filter(p => instance.inputs?.find(i => i.name === p.name)?.widget);
         widgets.forEach((p,i) => { if (!(p.name in instance.widgets_values_named) && i < (instance.widgets_values?.length || 0)) instance.widgets_values_named[p.name] = instance.widgets_values[i]; });
         const payload = {title,subgraph:current.definitions.subgraphs.find(s => s.id === node.type),instance,definitions:current.definitions.subgraphs};
         const send = () => api.fetchApi('/matthew_converter/convert', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
         let response = await send();
         let data = await response.json();
         if (response.status === 409 && data.exists) {
           if (!window.confirm('The node "'+data.title+'" already exists.\nDo you want to overwrite it?')) return;
           payload.overwrite_id = data.id;
           response = await send();
           data = await response.json();
         }
         if (!response.ok) throw new Error(data.error || 'Conversion failed');
         try {
           const defs = await app.getNodeDefs();
           if (!defs?.[data.id]) throw new Error('New node definition not found');
           await app.registerNodeDef(data.id, defs[data.id]);
           await app.updateVueAppNodeDefs(defs);
           console.info('[Matthew] Registered live in frontend:', data.id);
           window.alert((data.overwritten ? 'Updated: ' : 'Created: ')+data.title+'\nReady to use. No refresh or restart required. Original subgraph unchanged.');
         } catch (refreshError) {
           console.warn('[Matthew] Frontend refresh failed:', refreshError);
           window.alert((data.overwritten ? 'Updated: ' : 'Created: ')+data.title+'\nSaved successfully. Press F5 to refresh the node menu.');
         }
       } catch(e) { window.alert('Matthew Converter: '+e.message); }
      }});
    }
    return result;
  };
  node.getExtraMenuOptions = wrapper;
  patched.set(node, wrapper);
}
function scan() {
  for (const node of app.graph?._nodes || []) patch(node);
}
app.registerExtension({
  name: 'Matthew.SubgraphConverter',
  setup() {
    scan();
    // Recheck immediately before the canvas handles a context-menu gesture.
    const canvas = app.canvas?.canvas;
    if (canvas) {
      const prepare = () => scan();
      canvas.addEventListener('pointerdown', prepare, true);
      canvas.addEventListener('contextmenu', prepare, true);
    }
    console.info('[Matthew] Subgraph Converter v0.8.1 ready');
  },
  nodeCreated(node) { patch(node); },
  loadedGraphNode(node) { patch(node); },
  afterConfigureGraph() { scan(); }
});
