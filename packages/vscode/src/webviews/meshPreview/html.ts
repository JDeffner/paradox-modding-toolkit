import uiCss from "../shared/ui.css";
import { icon, type IconName } from "../shared/icons";

function tool(id: string, label: string, glyph: IconName, disabled = false): string {
  return `<button id="${id}" class="px-btn" data-variant="ghost" data-size="icon-sm" aria-label="${label}" data-tip="${label}"${disabled ? " disabled" : ""}>${icon(glyph)}</button>`;
}

export function meshPreviewHtml(opts: { nonce: string; scriptSrc: string; cspSource: string }): string {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${opts.cspSource} data: blob:; connect-src ${opts.cspSource}; style-src 'unsafe-inline'; script-src 'nonce-${opts.nonce}'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>3D Preview</title><style>${uiCss}
body { margin: 0; overflow: hidden; }
#app { height: 100vh; display: flex; flex-direction: column; }
#bar, #tools, #timeline { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 6px 10px; border-bottom: 1px solid var(--px-border); }
#title { font-weight: 600; margin-right: auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#layout { display: flex; min-height: 0; flex: 1; }
#workspace { flex: 1; min-width: 0; display: flex; flex-direction: column; }
label { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }
.px-dropdown { width: auto; max-width: 100%; }
#lod { max-width: 220px; }
#views { flex: 1; display: flex; min-height: 160px; }
.view { position: relative; flex: 1; min-width: 0; overflow: hidden; background: #20242a; }
.view + .view { border-left: 1px solid var(--px-border); }
.view canvas { display: block; width: 100%; height: 100%; touch-action: none; }
.view-label { position: absolute; top: 10px; left: 12px; color: #f1f1f1; background: #16191ecc; padding: 3px 7px; border-radius: var(--px-radius-sm); pointer-events: none; }
#views:not([data-compare]) .view-label { display: none; }
.view-status { position: absolute; left: 12px; right: 12px; top: 44px; white-space: pre-wrap; color: #f1f1f1; background: #16191ee6; padding: 8px; border-radius: var(--px-radius-sm); }
.view-status:empty { display: none; }
#chooseMesh { position: absolute; left: 12px; bottom: 12px; }
#timeline { border-top: 1px solid var(--px-border); border-bottom: 0; flex-wrap: nowrap; }
#animation { max-width: 240px; flex: 0 1 220px; min-width: 80px; }
#time { min-width: 50px; flex: 1; }
#timeLabel { font-size: var(--px-text-xs); font-variant-numeric: tabular-nums; white-space: nowrap; }
#inspector { flex-direction: column; }
.px-sidepanel-body { padding: 0; min-height: 0; }
.inspector-heading { display: flex; align-items: center; justify-content: space-between; padding: 12px 16px; border-bottom: 1px solid var(--px-border); }
.inspector-heading h2 { margin: 0; }
.inspector-content { padding: 16px; }
.inspector-content > section + section, .inspector-content > details, .inspector-content > details + section { border-top: 1px solid var(--px-border); margin-top: 16px; padding-top: 16px; }
h2, summary { font-size: var(--px-text-sm); font-weight: 600; margin: 0 0 10px; }
summary { display: flex; align-items: center; gap: 8px; cursor: pointer; list-style: none; }
summary::-webkit-details-marker { display: none; }
summary > .px-icon { width: 14px; height: 14px; color: var(--px-muted-fg); flex-shrink: 0; }
details[open] > summary > .disclosure { transform: rotate(90deg); }
details:not([open]) > summary { margin-bottom: 0; }
p { margin: 0; }
.muted { color: var(--px-muted-fg); font-size: var(--px-text-xs); }
.path { overflow-wrap: anywhere; font-family: var(--px-font-mono); font-size: var(--px-text-xs); }
.resource-title, .section-heading { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
.resource-title > .px-icon { color: var(--px-muted-fg); flex-shrink: 0; }
.resource-name { min-width: 0; flex: 1; font-weight: 600; overflow-wrap: anywhere; }
.section-heading h2 { margin: 0; flex: 1; }
.resource-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.resource-details { margin-top: 12px; }
.resource-details summary { font-size: var(--px-text-xs); color: var(--px-muted-fg); font-weight: 400; }
.resource-details .path { margin: 8px 0; }
.metrics { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); gap: 8px; margin: 10px 0; }
.metric { display: grid; gap: 2px; font-size: var(--px-text-xs); font-variant-numeric: tabular-nums; }
.metric > span:first-child { color: var(--px-muted-fg); }
#parts { display: grid; gap: 3px; }
.part { display: flex; gap: 6px; align-items: center; border-radius: var(--px-radius-md); padding: 4px 6px; }
.part[aria-current=true] { background: var(--px-muted); }
.part button { flex: 1; min-width: 0; text-align: left; overflow-wrap: anywhere; white-space: normal; justify-content: flex-start; height: auto; min-height: var(--px-h-sm); padding: 2px 4px; }
.part-count { color: var(--px-muted-fg); font-size: var(--px-text-xs); white-space: nowrap; }
.notice { display: grid; gap: 6px; padding: 8px 0; font-size: var(--px-text-xs); line-height: 1.5; }
.notice .px-badge { justify-self: start; }
.material-shader { display: flex; align-items: baseline; gap: 12px; margin: 10px 0 12px; }
.material-shader .path { min-width: 0; }
.texture-list { display: grid; gap: 4px; }
.texture-row { display: flex; align-items: center; gap: 4px; padding: 4px; border: 1px solid transparent; border-radius: var(--px-radius-md); }
.texture-row[data-selected] { background: var(--px-muted); border-color: var(--px-border); }
.texture-row > .texture-pick { display: flex; flex: 1; min-width: 0; align-items: flex-start; gap: 8px; padding: 4px; height: auto; white-space: normal; text-align: left; justify-content: flex-start; }
.texture-pick > .px-icon { margin-top: 2px; color: var(--px-muted-fg); flex-shrink: 0; }
.texture-label { display: grid; min-width: 0; gap: 3px; }
.texture-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--px-muted-fg); font-size: var(--px-text-xs); }
.texture-slot { display: flex; align-items: center; gap: 8px; }
.texture-slot .muted { font-weight: 400; }
.source-link { max-width: 100%; }
.texture-fields { display: grid; grid-template-columns: minmax(0,1fr) auto; gap: 12px; align-items: end; }
.texture-fields > .texture-field:first-child { grid-column: 1 / -1; }
.texture-field { display: grid; gap: 5px; min-width: 0; }
.texture-field > label, .texture-field > span { font-size: var(--px-text-xs); color: var(--px-muted-fg); }
.texture-fields .px-dropdown { width: 100%; }
.uv-field { height: var(--px-h-sm); display: flex; align-items: center; gap: 6px; font-size: var(--px-text-xs); }
.texture-frame { display: grid; place-items: center; margin-top: 12px; aspect-ratio: 1; overflow: hidden; border: 1px solid var(--px-border); border-radius: var(--px-radius-md); background-color: var(--px-bg); background-image: conic-gradient(var(--px-muted) 25%, transparent 0 50%, var(--px-muted) 0 75%, transparent 0); background-size: 16px 16px; }
#textureCanvas { display: block; width: 100%; height: 100%; object-fit: contain; }
#textureEmpty { padding: 20px; text-align: center; color: var(--px-muted-fg); background: var(--px-bg); font-size: var(--px-text-sm); }
#textureStatus { margin-top: 8px; min-height: 1.4em; font-variant-numeric: tabular-nums; }
.detail-row { display: grid; gap: 3px; padding: 7px 0; font-size: var(--px-text-sm); }
#usages { display: grid; gap: 8px; font-size: var(--px-text-xs); line-height: 1.5; }
#choices:empty { display: none; }
#choices { max-width: min(100%, 420px); }
#displayOptions { position: relative; margin-left: auto; }
#displayOptions summary { list-style: none; margin: 0; }
#displayOptions > .display-options { position: absolute; right: 0; top: 34px; z-index: 20; min-width: 180px; display: grid; gap: 12px; padding: 14px; border: 1px solid var(--px-border); border-radius: var(--px-radius); background: var(--px-bg); box-shadow: 0 8px 24px #0005; }
#clip { width: 100%; }
#backgroundTools { display: inline-flex; }
@media(max-width:760px) { #title { max-width: 180px; } .px-sidepanel { --px-sidepanel-width: 280px !important; } #timeline { flex-wrap: wrap; } #animation { max-width: none; flex-basis: 100%; } }
</style></head><body><div id="app">
<header id="bar"><span id="title">3D Preview</span><div id="choices"></div>
${tool("refresh", "Refresh", "rotate")}${tool("fit", "Fit to view", "focus")}
<button id="openFile" class="px-btn" data-variant="ghost" data-size="sm">${icon("externalLink")} Open / edit...</button>
<label><input id="compare" type="checkbox">Vanilla</label>
${tool("capture", "Save PNG", "camera", true)}
${tool("toggleInspector", "Toggle inspector", "panelRightClose")}</header>
<div id="layout"><main id="workspace">
<div id="tools">
<button id="mode" aria-label="Display mode"></button>
<label id="lodControl">LOD <button id="lod" aria-label="Level of detail"></button></label>
<details id="displayOptions"><summary class="px-btn" data-variant="ghost" data-size="icon-sm" aria-label="Display options" data-tip="Display options">${icon("settings")}</summary><div class="display-options">
<label><input id="backfaces" type="checkbox">Back faces</label>
<label><input id="axes" type="checkbox" checked>Axes and bounds</label>
<label><input id="bones" type="checkbox">Bones and locators</label>
<label><input id="clipEnabled" type="checkbox">Clipping plane</label>
<input id="clip" type="range" min="0" max="100" value="50" aria-label="Clipping plane position" disabled>
<div id="backgroundTools"><span class="muted">Background</span></div>
</div></details><span data-tip="Left-drag: orbit · Middle- or right-drag: pan · Scroll: zoom · Click: select" tabindex="0" aria-label="Camera controls">${icon("circleHelp")}</span>
</div><div id="views">
<div id="currentView" class="view"><span class="view-label">Current</span><div id="currentStatus" class="view-status" role="status">Loading...</div><button id="chooseMesh" class="px-btn" data-variant="default" data-size="sm" hidden>Choose model</button></div>
<div id="vanillaView" class="view" hidden><span class="view-label">Vanilla</span><div id="vanillaStatus" class="view-status" role="status"></div></div>
</div>
<div id="timeline" hidden>
<button id="animation" aria-label="Animation"></button>
${tool("play", "Play", "play")}${tool("restart", "Restart", "rotate")}
<input id="time" type="range" min="0" max="1" step="0.001" value="0" aria-label="Playback position">
<output id="timeLabel">0.00 s</output>
<button id="speed" aria-label="Playback speed"></button>
<label><input id="loop" type="checkbox" checked>Loop</label>
</div></main>
<aside id="inspector" class="px-sidepanel" data-side="right" aria-label="3D inspector"><div class="px-sidepanel-resizer"></div><div class="inspector-heading"><h2>Inspector</h2><span id="inspectorSide" class="px-badge" data-variant="outline">Current</span></div><div class="px-sidepanel-body"><div class="inspector-content">
<section id="resource"></section>
<section id="partsSection"><div class="section-heading"><h2>Parts</h2><span id="partCount" class="muted"></span></div><div id="parts"></div></section>
<section id="material"></section>
<details id="textureSection" hidden open><summary>${icon("chevronRight", "px-icon disclosure")}Texture inspection</summary>
<div class="texture-fields"><div class="texture-field"><label for="textureSlot">Texture</label><button id="textureSlot" aria-label="Texture slot"></button></div>
<div class="texture-field"><label for="channel">Channel</label><button id="channel" aria-label="Texture channel"></button></div><label class="uv-field" data-tip="Show the selected part's first UV set"><span class="px-switch"><input id="uv" type="checkbox" aria-label="UV overlay" checked><span></span></span>UV overlay</label></div>
<div class="texture-frame"><canvas id="textureCanvas" width="512" height="512" aria-label="Texture preview" hidden></canvas><p id="textureEmpty" role="status">Select a texture to inspect.</p></div><p id="textureStatus" class="muted" role="status"></p></details>
<section id="attachments" hidden></section><details id="locatorList" hidden></details>
<details id="warningsSection" hidden><summary>${icon("chevronRight", "px-icon disclosure")}<span id="warningsTitle">Preview limits</span><span id="warningCount" class="px-badge" data-variant="outline"></span></summary><div id="warnings"></div></details>
<section><div class="section-heading"><h2>Used by</h2><button id="findUsages" class="px-btn" data-variant="ghost" data-size="sm">${icon("search")} Find usages</button></div><div id="usages" role="status"><p class="muted">Find references to this resource.</p></div></section>
</div></div></aside></div></div><script nonce="${opts.nonce}" src="${opts.scriptSrc}"></script></body></html>`;
}
