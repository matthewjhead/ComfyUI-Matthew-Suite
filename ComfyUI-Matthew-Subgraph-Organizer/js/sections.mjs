// Pure layout helpers. Layout spacers never enter node.widgets.
export const KEY = "matthew.organizer.sections";
export const VERSION = 1;
export const FOLD_KEY = "matthew.organizer.folded";
export const HEIGHT = 24;
export const DEFAULT_COLOR = "#a9c5e1";

export function normalize(raw) {
    if (!raw || raw.version !== VERSION || !Array.isArray(raw.sections)) return [];
    const used = new Set();
    return raw.sections.flatMap(s => {
        if (!s || typeof s.id !== "string" || used.has(s.id) ||
            typeof s.title !== "string" || typeof s.before !== "string" ||
            !s.title.trim() || !Number.isInteger(s.occurrence) || s.occurrence < 0) return [];
        used.add(s.id);
        return [{
            id: s.id, title: s.title.trim().slice(0, 100),
            color: /^#[0-9a-f]{6}$/i.test(s.color) ? s.color : DEFAULT_COLOR,
            before: s.before, occurrence: s.occurrence
        }];
    }).slice(0, 100);
}

export function widgetEntries(widgets) {
    const seen = new Map();
    return Array.from(widgets || []).flatMap(widget => {
        if (!widget || typeof widget.name !== "string") return [];
        const name = widget.name;
        const occurrence = seen.get(name) || 0;
        seen.set(name, occurrence + 1);
        return [{
            widget, before: name, occurrence,
            label: String(widget.label || name) + (occurrence ? " (#" + (occurrence + 1) + ")" : "")
        }];
    });
}

export function anchorKey(s) { return JSON.stringify([s.before, s.occurrence]); }

// Only hide standard canvas widgets. DOM/preview/unknown custom controls
// and externally connected sockets remain visible so their UI stays valid.
export function canFoldWidget(node, widget) {
    const type = String(widget?.type || "").toLowerCase();
    if (!["number","slider","combo","toggle","boolean","string","text","button","knob"].includes(type)) return false;
    if (widget.element || widget.inputEl || widget.options?.multiline || widget.options?.forceInput) return false;
    return !(node.inputs || []).some(input =>
        input.link != null && (input.name === widget.name || input.widget?.name === widget.name));
}

export function foldedIds(raw, sections) {
    const allowed = new Set(sections.map(s => s.id));
    return new Set(Array.isArray(raw) ? raw.filter(id => typeof id === "string" && allowed.has(id)) : []);
}

export function layoutSpacers(node, nativeWidgets, allWidgets, sections, cache, folded = new Set()) {
    const entries = widgetEntries(allWidgets);
    const wanted = new Map();
    for (const section of sections) {
        const key = anchorKey(section);
        if (!wanted.has(key)) wanted.set(key, []);
        wanted.get(key).push(section);
    }
    const byWidget = new Map(entries.map(e => [e.widget, e]));
    const out = [], active = [], hidden = new Set();
    let current = null;
    const live = new Set(sections.map(s => s.id));
    for (const id of cache.keys()) if (!live.has(id)) cache.delete(id);
    for (const w of nativeWidgets) {
        // Some frontend versions return shallow copies of the widget array.
        // Match by widget identity first, or by a unique name when necessary.
        const byName = entries.filter(e => e.before === w.name);
        const entry = byWidget.get(w) || (byName.length === 1 ? byName[0] : null);
        const visible = !w.hidden && !(w.advanced && node.showAdvanced === false);
        if (entry && visible) {
            for (const section of wanted.get(anchorKey(entry)) || []) {
                let spacer = cache.get(section.id);
                if (!spacer) {
                    spacer = {
                        name: "__matthew_layout_" + section.id,
                        type: "custom", value: "", node,
                        options: { serialize: false }, serialize: false,
                        hidden: false, advanced: false, disabled: true,
                        y: NaN, last_y: NaN, computedHeight: HEIGHT, margin: 0,
                        computeSize: () => [0, HEIGHT],
                        computeLayoutSize: () => ({ minWidth: 0, minHeight: HEIGHT, maxHeight: HEIGHT }),
                        // Some layout implementations also invoke render hooks.
                        draw() {}, drawWidget() {}, onClick() {}, onPointerDown() { return false; }
                    };
                    cache.set(section.id, spacer);
                }
                spacer.section = section;
                spacer.anchor = w;
                spacer.collapsed = folded.has(section.id);
                spacer.foldable = 0;
                spacer.hiddenCount = 0;
                current = spacer;
                out.push(spacer);
                active.push(spacer);
            }
        }
        if (current && visible && canFoldWidget(node, w)) {
            current.foldable++;
            if (current.collapsed) {
                current.hiddenCount++;
                hidden.add(w);
                continue;
            }
        }
        out.push(w);
    }
    return { widgets: out, active, hidden };
}

export function paintSections(ctx, node, active, hits = [], folding = true) {
    hits.length = 0;
    if (!ctx || node.collapsed || node.flags?.collapsed) return 0;
    const width = Number(node.size?.[0]);
    const height = Number(node.size?.[1]);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 44) return 0;
    let painted = 0;
    ctx.save();
    try {
        ctx.font = "600 11px sans-serif";
        ctx.textBaseline = "middle";
        ctx.textAlign = "center";
        ctx.lineWidth = 1;
        for (const spacer of active) {
            const y = Number(spacer.y);
            const h = Number(spacer.computedHeight) || HEIGHT;
            const anchorY = Number(spacer.anchor?.y);
            // Never paint over a native widget if layout failed or has not run.
            if (!Number.isFinite(y) || y < 0 || y + h > height + 1 ||
                (!spacer.collapsed && (!Number.isFinite(anchorY) || anchorY < y + h - 2))) continue;
            const midY = y + h / 2;
            const midX = width / 2;
            const available = Math.max(12, width - 58);
            const clickable = folding && spacer.foldable > 0;
            const arrow = clickable ? (spacer.collapsed ? "▸ " : "▾ ") : "";
            let title = arrow + spacer.section.title;
            while (title.length > 1 && ctx.measureText(title).width > available) {
                title = title.slice(0, -2) + "…";
            }
            const half = Math.min(available, ctx.measureText(title).width) / 2 + 8;
            const color = spacer.section.color;
            ctx.strokeStyle = color;
            ctx.fillStyle = color;
            const alpha = ctx.globalAlpha;
            ctx.globalAlpha = alpha * 0.6;
            ctx.beginPath();
            ctx.moveTo(12, midY);
            ctx.lineTo(Math.max(12, midX - half), midY);
            ctx.moveTo(Math.min(width - 12, midX + half), midY);
            ctx.lineTo(width - 12, midY);
            ctx.stroke();
            ctx.globalAlpha = alpha;
            ctx.fillText(title, midX, midY, available);
            if (clickable) hits.push({id: spacer.section.id, x: 8, y, width: width - 16, height: h});
            painted++;
        }
    } finally { ctx.restore(); }
    return painted;
}

// Synchronous projection of the native widget list for drawing / hit-testing.
// Never edit the original array or the widget values. Restore the exact
// descriptor even on exceptions. Serialization can request the complete list.
export function filterFoldedWidgets(widgets, full, hidden) {
    const counts = new Map();
    for (const w of full) counts.set(w.name, (counts.get(w.name) || 0) + 1);
    const hiddenNames = new Set([...hidden].filter(w => counts.get(w.name) === 1).map(w => w.name));
    return widgets.filter(w => !hidden.has(w) && !hiddenNames.has(w.name));
}

export function withWidgetProjection(node, state, callback) {
    if (!state.hidden?.size || state.projectionDepth || state.foldDisabled) return callback();
    const own = Object.getOwnPropertyDescriptor(node, "widgets");
    if (own && !own.configurable) throw new Error("Non-configurable widgets property");
    const full = node.widgets;
    if (!Array.isArray(full)) throw new Error("Widget projection is not an array");
    const visible = filterFoldedWidgets(full, full, state.hidden);
    // Preserve the underlying widget array for nested layout and serialization.
    Object.defineProperty(node, "widgets", {
        configurable: true, enumerable: own?.enumerable ?? false,
        get() { return state.depth || state.forceFull ? full : visible; }
    });
    state.projectionFull = full;
    state.projectionDepth = (state.projectionDepth || 0) + 1;
    try { return callback(); }
    finally {
        state.projectionDepth--;
        state.projectionFull = null;
        if (own) Object.defineProperty(node, "widgets", own);
        else delete node.widgets;
    }
}

export function sectionHit(hits, x, y) {
    return hits.find(h => x >= h.x && x <= h.x + h.width && y >= h.y && y < h.y + h.height) || null;
}
