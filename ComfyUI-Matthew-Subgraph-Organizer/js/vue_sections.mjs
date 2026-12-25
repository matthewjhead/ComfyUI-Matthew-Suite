// Nodes 2.0 visual adapter. Never mutates the graph's widgets, values or links.
// The renderer's DOM is not a public extension API; fail closed if it changes.
import { anchorKey, widgetEntries, canFoldWidget, foldedIds, FOLD_KEY } from "./sections.mjs";

const ROOT = ".lg-node[data-node-id]";
const GRID = ".lg-node-widgets[data-widgets-grid-node-id]";
const ROW = ".lg-node-widget[data-widget-name]";
const HEAD = "matthew-vue-section";
const HIDDEN = "matthew-vue-section-hidden";

export function planRows(node, rows, sections) {
    const entries = widgetEntries(node.widgets);
    const entriesByName = new Map(), rowsByName = new Map(), wanted = new Map();
    for (const entry of entries) {
        if (!entriesByName.has(entry.before)) entriesByName.set(entry.before, []);
        entriesByName.get(entry.before).push(entry);
    }
    for (const row of rows) {
        const name = row.dataset.widgetName;
        if (!rowsByName.has(name)) rowsByName.set(name, []);
        rowsByName.get(name).push(row);
    }
    // Duplicate names may have hidden/advanced rows. Decline ambiguous mapping.
    const mapping = new Map();
    for (const [name, list] of rowsByName) {
        const candidates = entriesByName.get(name);
        if (!candidates || list.length !== candidates.length) continue;
        list.forEach((row, i) => mapping.set(row, candidates[i]));
    }
    for (const section of sections) {
        const key = anchorKey(section);
        if (!wanted.has(key)) wanted.set(key, []);
        wanted.get(key).push(section);
    }
    const folded = foldedIds(node.properties?.[FOLD_KEY], sections);
    const headers = [], hidden = new Set();
    let current = null;
    // If a real widget socket is connected, avoid moving that node's DOM
    // altogether: Vue's graph layout store owns its cable coordinates.
    const linkedWidget = (node.inputs || []).some(input =>
        input.link != null && entries.some(e => e.before === input.name || e.before === input.widget?.name));
    if (linkedWidget) return {headers, hidden, linkedWidget};
    for (const row of rows) {
        const entry = mapping.get(row);
        if (!entry || entry.widget.hidden || (entry.widget.advanced && node.showAdvanced === false)) {
            current = null; // unknown row: do not fold past it
            continue;
        }
        for (const section of wanted.get(anchorKey(entry)) || []) {
            current = {section, row, folded: folded.has(section.id), foldable: 0};
            headers.push(current);
        }
        if (current && canFoldWidget(node, entry.widget)) {
            current.foldable++;
            if (current.folded) hidden.add(row);
        }
    }
    return {headers, hidden, linkedWidget};
}


// Current Nodes 2.0 wraps widget rows in a column/row subgrid. Use the
// outer wrapper when it belongs to exactly one widget, including its
// unlinked input socket. If a subgrid is shared, use the row itself.
// Never move/remove any native element; inject only our own button.
export function rowTargets(grid, rows) {
    const parents = new Map(), targets = new Map();
    for (const row of rows) {
        const parent = row.parentElement;
        if (parent === grid) {
            targets.set(row, row);
            continue;
        }
        if (!parent || parent.parentElement !== grid ||
            !["col-span-full", "grid", "grid-cols-subgrid", "grid-rows-subgrid"]
                .every(name => parent.classList.contains(name))) return null;
        if (!parents.has(parent)) parents.set(parent, []);
        parents.get(parent).push(row);
    }
    for (const [parent, children] of parents) {
        if (parent.querySelector(ROOT) || parent.querySelector(GRID)) return null;
        for (const row of children) targets.set(row, children.length === 1 ? parent : row);
    }
    return targets;
}

function nodeForGrid(app, grid) {
    const root = grid.closest(ROOT);
    const id = grid.dataset.widgetsGridNodeId;
    if (!root || id == null || root.dataset.nodeId !== id) return null;
    const graph = app.canvas?.graph || app.graph;
    if (!graph) return null;
    return graph.getNodeById?.(id)
        || (/^-?\d+$/.test(id) ? graph.getNodeById?.(Number(id)) : null)
        || graph._nodes?.find(n => String(n.id) === id) || null;
}

function removeState(state) {
    for (const button of state.buttons.values()) button.remove();
    for (const row of state.hidden) row.classList.remove(HIDDEN);
    state.buttons.clear();
    state.hidden.clear();
}

function createHeader(doc, slot, onToggle, node) {
    const button = doc.createElement("button");
    button.type = "button";
    button.className = HEAD;
    button.dataset.matthewSectionId = slot.section.id;
    const title = doc.createElement("span");
    title.className = HEAD + "-title";
    button.append(title);
    // Let the header behave like a real button, rather than a node drag surface.
    for (const type of ["pointerdown", "pointerup", "pointermove", "mousedown", "mouseup", "dblclick"]) {
        button.addEventListener(type, event => event.stopPropagation());
    }
    button.addEventListener("click", event => {
        event.stopPropagation();
        event.preventDefault();
        if (!button.disabled) onToggle(node, button.dataset.matthewSectionId);
    });
    return button;
}

function updateHeader(button, slot) {
    const {section, foldable, folded} = slot;
    const text = (foldable ? (folded ? "▸ " : "▾ ") : "") + section.title;
    if (button.firstElementChild.textContent !== text) button.firstElementChild.textContent = text;
    if (button.style.color !== section.color && button.dataset.matthewColor !== section.color) {
        button.style.color = section.color;
        button.dataset.matthewColor = section.color;
    }
    button.disabled = !foldable;
    button.title = foldable ? (folded ? "Expand " : "Collapse ") + section.title : section.title;
    if (foldable) button.setAttribute("aria-expanded", String(!folded));
    else button.removeAttribute("aria-expanded");
}

export function createVueSections({app, enabled, sections, eligible, onToggle, warn = console.warn,
    doc = globalThis.document, win = globalThis.window}) {
    const managed = new Map();
    const warned = new WeakSet();
    let queued = false, started = false, observer, timer;
    function cleanup(grid) {
        const state = managed.get(grid);
        if (state) removeState(state);
        managed.delete(grid);
    }
    function reconcile(grid) {
        const node = nodeForGrid(app, grid);
        const data = node && eligible(node) ? sections(node) : [];
        if (!node || !data.length || node.collapsed || node.flags?.collapsed) { cleanup(grid); return; }
        const rows = [...grid.querySelectorAll(ROW)].filter(row => row.closest(GRID) === grid);
        const targets = rowTargets(grid, rows);
        if (!rows.length || !targets) { cleanup(grid); return; }
        const plan = planRows(node, rows, data);
        if (!plan.headers.length) { cleanup(grid); return; }
        if (managed.get(grid)?.node !== node) cleanup(grid);
        let state = managed.get(grid);
        if (!state) { state = {node, buttons: new Map(), hidden: new Set()}; managed.set(grid, state); }
        const active = new Set(plan.headers.map(h => h.section.id));
        for (const [id, button] of state.buttons) {
            if (!active.has(id)) { button.remove(); state.buttons.delete(id); }
        }
        // Work backwards so multiple headings at one anchor stay in order.
        let previousRow = null, next = null;
        for (let i = plan.headers.length - 1; i >= 0; i--) {
            const slot = plan.headers[i];
            const anchor = targets.get(slot.row);
            if (anchor !== previousRow) next = anchor;
            const parent = anchor.parentElement;
            let button = state.buttons.get(slot.section.id);
            if (!button) { button = createHeader(doc, slot, onToggle, node); state.buttons.set(slot.section.id, button); }
            updateHeader(button, slot);
            if (button.parentElement !== parent || button.nextElementSibling !== next) parent.insertBefore(button, next);
            previousRow = anchor;
            next = button;
        }
        const hiddenTargets = new Set([...plan.hidden].map(row => targets.get(row)));
        for (const row of state.hidden) if (!hiddenTargets.has(row)) row.classList.remove(HIDDEN);
        for (const row of hiddenTargets) if (!row.classList.contains(HIDDEN)) row.classList.add(HIDDEN);
        state.hidden = hiddenTargets;
    }
    function scan() {
        if (!doc) return;
        if (!enabled()) { for (const grid of managed.keys()) cleanup(grid); return; }
        const grids = new Set(doc.querySelectorAll(GRID));
        for (const grid of managed.keys()) if (!grids.has(grid)) cleanup(grid);
        for (const grid of grids) {
            try { reconcile(grid); }
            catch (err) {
                cleanup(grid);
                if (!warned.has(grid)) { warned.add(grid); warn("Nodes 2.0 layout unavailable; native widgets preserved.", err); }
            }
        }
    }
    function schedule() {
        if (!doc || !win || queued) return;
        queued = true;
        win.requestAnimationFrame(() => { queued = false; scan(); });
    }
    function start() {
        if (started || !doc?.body || !win) return;
        started = true;
        const style = doc.createElement("style");
        style.dataset.matthewVueSections = "true";
        style.textContent = `
            .${HEAD} {
                grid-column:1 / -1; display:flex; align-items:center;
                gap:8px; width:100%; min-width:0; height:24px;
                box-sizing:border-box; margin:0; padding:0 6px;
                background:transparent; border:0; color:inherit;
                font:600 11px/1.2 system-ui,sans-serif; cursor:pointer;
                pointer-events:auto;
            }
            .${HEAD}:before, .${HEAD}:after {
                content:""; flex:1 1 0; min-width:6px; height:1px;
                background:currentColor; opacity:.6;
            }
            .${HEAD}-title { max-width:80%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
            .${HEAD}:disabled { cursor:default; opacity:1; }
            .${HEAD}:focus-visible { outline:1px solid currentColor; border-radius:3px; }
            .${HIDDEN} { display:none !important; }
        `;
        doc.head.append(style);
        observer = new win.MutationObserver(records => {
            if (!enabled() && !managed.size) return;
            if (records.some(record => {
                const target = record.target;
                if (target.nodeType === 1 && (target.closest?.(ROOT) || target.closest?.(GRID))) return true;
                return [...record.addedNodes, ...record.removedNodes].some(el => el.nodeType === 1 &&
                    (el.matches?.(ROOT) || el.matches?.(GRID) || el.querySelector?.(GRID)));
            })) schedule();
        });
        observer.observe(doc.body, {subtree:true, childList:true, attributes:true,
            attributeFilter:["data-widget-name","data-node-id","data-widgets-grid-node-id"]});
        // Catch renderer switches, prop-only changes and link changes without
        // needing private Vue stores or a continuous animation loop.
        timer = win.setInterval(() => { if (enabled() || managed.size) schedule(); }, 600);
        schedule();
    }
    function stop() {
        observer?.disconnect();
        if (timer != null) win.clearInterval(timer);
        for (const grid of managed.keys()) cleanup(grid);
        doc?.head?.querySelector("style[data-matthew-vue-sections]")?.remove();
        started = false;
    }
    return {start, schedule, scan, stop};
}
