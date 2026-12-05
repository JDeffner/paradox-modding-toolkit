import pageCss from "./style.css";
import { icon } from "../shared/icons";
import { webviewHtml } from "../shared/html";

export function particleEditorHtml(nonce: string, script: string): string {
  const button = (id: string, glyph: Parameters<typeof icon>[0], label: string): string =>
    `<button id="${id}" class="px-btn" data-variant="ghost" data-size="icon-sm" data-tip="${label}" aria-label="${label}">${icon(glyph)}</button>`;
  return webviewHtml({
    title: "Particle graph",
    nonce,
    scriptSrc: script,
    css: pageCss,
    body: `<div id="app"><div id="toolbar"><span id="name">Particle graph</span>${button("source", "fileText", "Open source")}${button("templates", "folderOpen", "Load node templates from another graph")}${button("add", "plus", "Add node")}${button("undo", "undo", "Undo")}${button("redo", "redo", "Redo")}<span class="spacer"></span>${button("preview", "play", "Preview particle effect")}<button id="save" class="px-btn" data-variant="default" data-size="sm">Save</button>${button("refresh", "rotate", "Refresh graph")}${button("details", "panelRightClose", "Toggle node details")}</div><div id="error" role="alert"></div><div id="body"><div id="stage" aria-label="Particle graph canvas"><div id="world"><svg id="connections" aria-hidden="true"></svg><div id="nodes"></div></div><div id="footer">${button("zoomOut", "zoomOut", "Zoom out")}<span id="zoom">100%</span>${button("zoomIn", "zoomIn", "Zoom in")}${button("fit", "maximize", "Fit graph")}<span id="status" role="status">Loading graph…</span></div></div><aside id="panel" class="px-sidepanel" data-side="right"><div class="px-sidepanel-resizer"></div><div id="inspector"><p class="note">Select a node to edit its values and connections.</p></div></aside></div></div>`,
  });
}
