import pageCss from "./style.css";
import { webviewHtml } from "../shared/html";

export function mapEditorHtml(script: string, nonce: string, cspSource: string): string {
  return webviewHtml({
    title: "Map Tools",
    nonce,
    scriptSrc: script,
    css: pageCss,
    csp: [`img-src ${cspSource} blob:`, `connect-src ${cspSource}`],
    body: `<header><strong>Map Tools</strong><button id="layer" aria-label="Map layer"></button><button id="fit" class="px-btn" data-variant="outline">Fit map</button><button id="zoomIn" class="px-btn" data-variant="ghost" aria-label="Zoom in">+</button><button id="zoomOut" class="px-btn" data-variant="ghost" aria-label="Zoom out">−</button><span id="source"></span><button id="raw" class="px-btn" data-variant="outline">Open source</button><button id="save" class="px-btn" data-variant="default">Save</button></header><div id="stage"><canvas id="map" aria-label="Map, drag to pan and scroll to zoom" tabindex="0"></canvas><span id="mapStatus">Loading map…</span></div><p id="warnings"></p><div class="controls"><button id="tableKind" aria-label="Map table"></button><input id="search" class="px-input" placeholder="Filter table" aria-label="Filter table"><button id="add" class="px-btn" data-variant="outline">Add row</button><span id="count"></span></div><form id="addForm" hidden></form><div class="table-scroll"><table><thead id="head"></thead><tbody id="rows"></tbody></table></div><footer><button id="previous" class="px-btn" data-variant="outline">Previous</button><span id="page"></span><button id="next" class="px-btn" data-variant="outline">Next</button><span>Changes use the editor's undo and save commands.</span></footer><div id="status" role="status" aria-live="polite"></div>`,
  });
}
