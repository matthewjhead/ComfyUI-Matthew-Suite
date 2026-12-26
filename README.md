# Matthew Suite for ComfyUI

**Turn subgraphs into reusable nodes. Keep complex node interfaces organized.**

A free, open-source collection of extensions for ComfyUI, built around practical workflows. Install either extension on its own or use them together.

| Extension | Version | Purpose |
| --- | --- | --- |
| [Matthew Converter](ComfyUI-Matthew-Converter/) | 0.8.5 beta | Convert a supported subgraph into a reusable custom node |
| [Matthew Subgraph Organizer](ComfyUI-Matthew-Subgraph-Organizer/) | 0.4.1 beta | Add named, colored, collapsible widget sections to subgraphs and converted nodes |

## Features

### Matthew Converter

- Right-click a supported top-level subgraph to register a reusable custom node.
- Generated nodes are visible in the **Matthew** category and can be added to other workflows.
- Preserves exposed inputs, outputs and widget defaults for supported subgraphs.
- Creates readable JSON filenames based on the node name.
- Overwrite an existing generated node after confirmation, keeping its internal ID.
- Live registration on compatible frontends: normally no server restart is needed after a conversion.
- Supports many nested subgraphs and fixed dynamic-combo selections.
- If the Organizer is installed, compatible section titles, colors and anchors are exported too.

### Matthew Subgraph Organizer

- Add headings between exposed widgets (for example **SAMPLER**, **UPSCALER**, **VEDA**).
- Choose each heading's title, color and position.
- Click headings to fold or unfold standard widgets; collapse or expand all from the context menu.
- Works with the classic canvas and the tested Nodes 2.0 HTML renderer.
- The section layout and fold state are stored in the workflow; values and execution remain unchanged.
- Converted nodes inherit compatible section headings from the original subgraph.

## Installation

1. Download the release ZIP, or choose **Code â†’ Download ZIP** on this repository.
2. Extract the archive.
3. Copy the two extension folders below into your actual `ComfyUI/custom_nodes/` directory, **not inside an additional suite folder**.

   ```text
   ComfyUI/
     custom_nodes/
       ComfyUI-Matthew-Converter/
         __init__.py
         js/
       ComfyUI-Matthew-Subgraph-Organizer/
         __init__.py
         js/
   ```

4. Restart ComfyUI once, then hard-refresh the browser (Ctrl+Shift+R on Windows).

No additional Python packages or model downloads are required by the extensions themselves. You still need all the custom nodes, models and other dependencies used by your original subgraph.

**Updating an existing installation:** merge the folders, rather than deleting the old Converter folder. Back up and keep its `generated/` directory. Generated node definitions are not included in this repository.

## Quick start

### Convert a subgraph

1. Create a subgraph and expose the required inputs, widgets and outputs.
2. Right-click the subgraph and choose **Matthew - Convert to Custom Node**.
3. Enter a unique name. To replace a previous conversion, use its existing name and confirm the overwrite. Keep the queue idle while overwriting.
4. Add the generated node from the **Matthew** category or search by name. If it is not immediately available, refresh the browser.
5. The original subgraph remains unchanged. Keep a copy of it for later editing and reconversion.

The generated node uses ComfyUI graph expansion at runtime. It is an ordinary reusable node rather than an editable subgraph in the canvas. It is **not** encryption, code protection or a way of packaging third-party dependencies.

### Organize a node

1. Right-click a subgraph or a Matthew-generated node.
2. Choose **Matthew: Add Section** or **Matthew: Manage Sections**.
3. Choose a section name, color and the widget it should appear before, then save.
4. Click the heading's chevron to collapse or expand its widgets.
5. Save your workflow to keep the layout and fold state.

## Compatibility and known limitations

This is the first public beta, not a guarantee of compatibility with every ComfyUI build. Both renderers and a real generation with folded sections were tested in the developer's local installation; automated tests cover selected logic and mocked frontend behavior.

- **Nodes 2.0 advanced parameters:** if some parameters appear missing, look for `advanced` in ComfyUI Settings and enable **Always show advanced widgets on all nodes**, or use the node's native advanced-input controls if available. The Converter can preserve the original advanced-input designation; this is normal frontend behavior.
- **Manual node height:** a manually stretched node may retain extra blank space when a section is folded. Shrinking it manually can restore automatic sizing.
- **Connected widget sockets:** in Nodes 2.0, Organizer intentionally leaves nodes with externally linked widget inputs undecorated to avoid misaligning wires. Unknown/custom widget types and unsupported DOM layouts are not folded or decorated.
- **Subgraph conversion:** direct or ambiguous outputs, some bypass configurations, exposed dynamic selectors, unsupported node modes, and some custom widgets or nested graphs may not be convertible. Validation errors are reported rather than silently accepting an unsupported graph.
- Existing generated nodes are not automatically regenerated when their source subgraph changes. Reconvert and confirm overwrite when appropriate.
- For reproducibility and sharing, preserve the generated JSON definition and the original workflow. Another ComfyUI installation must have the Converter and all referenced node implementations/models.
- Nodes 2.0 is evolving; the Organizer uses a reversible DOM adapter. If a frontend update breaks its visual headings, switch to classic mode and report the version.

## Compatibility

- Minimum supported ComfyUI version: v0.45.2
- Tested with ComfyUI v0.45.2 and v0.50.0
- Classic Canvas and Nodes 2.0 supported
- No additional Python dependencies required
- Available through ComfyUI Manager

Older ComfyUI versions may not be compatible due to
differences in subgraph and widget serialization.

## Troubleshooting

- Missing context-menu items? Restart ComfyUI, hard-refresh the browser and check the browser console.
- Generated node not in search? Refresh the browser after converting.
- Heading missing after conversion? Confirm the original heading is anchored to an exposed widget, ensure both extensions are up to date, and try reconverting from the saved source subgraph.
- A conversion fails? Keep the original subgraph and include the exact error, ComfyUI version and a minimal reproducible workflow when reporting an issue.

## Development

From the repository root:

```bash
python -m unittest discover -s ComfyUI-Matthew-Converter/tests -p "test_*.py"
node --test ComfyUI-Matthew-Subgraph-Organizer/tests/*.test.mjs
```

The Python helper tests do not require a live ComfyUI server. The JavaScript tests use Node's built-in test runner and simulated layout/DOM structures. A separate optional Chromium/Playwright fixture is included; it requires those tools and is not part of the standard test run.

## Support the project

The extensions are free to use. Contributions, bug reports and feedback are welcome. Optional donations will never be required to use the project.

Made by Matthew. Not affiliated with or endorsed by ComfyUI.

## License

[MIT License](LICENSE).

## Screenshots

### Matthew Converter

Convert subgraphs into reusable custom nodes directly from the context menu.

![Convert to Custom Node](assets/converter-menu.png)

#### Original subgraph vs. converted custom node

![Before and after conversion](assets/converter-before-after.png)

### Matthew Subgraph Organizer

Organize complex node interfaces with colored, collapsible widget sections.

| Expanded sections | Collapsed sections |
| :---: | :---: |
| ![Expanded](assets/organizer-expanded.png) | ![Collapsed](assets/organizer-collapsed.png) |

Keep your workflows clean, compact and easy to navigate.

## â˜• Support the project

If you find my custom nodes useful, consider buying me a coffee!

Your support helps me maintain and improve Matthew Suite,
develop new features, and upgrade my AI development hardware.

[![Buy Me a Coffee](https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png)](https://buymeacoffee.com/jpntsyuom)

