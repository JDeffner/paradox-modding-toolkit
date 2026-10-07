import uiCss from "../shared/ui.css";
import { icon } from "../shared/icons";

export function resourcePreviewHtml(scriptSrc: string, nonce: string, cspSource: string): string {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${cspSource}; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'">
<title>Resource Inspection</title><style>${uiCss}
body{margin:0}header{display:flex;align-items:center;gap:6px;padding:8px 12px;border-bottom:1px solid var(--px-border)}#title{font-weight:600;margin-right:auto;overflow-wrap:anywhere}main{display:grid;grid-template-columns:minmax(230px,1fr) minmax(280px,1fr);gap:20px;padding:16px}section{min-width:0}h2{font-size:var(--px-text-sm)}table{width:100%;border-collapse:collapse;font-size:var(--px-text-xs)}td{padding:6px;border-bottom:1px solid var(--px-border);overflow-wrap:anywhere;vertical-align:top}td:first-child{color:var(--px-muted-fg)}.resource{padding:10px 0;border-bottom:1px solid var(--px-border);display:flex;gap:10px;align-items:flex-start}.resource img{width:80px;height:80px;object-fit:contain;background:var(--px-muted);border-radius:var(--px-radius-sm)}.resource-content{min-width:0;flex:1;display:grid;gap:5px}.path{overflow-wrap:anywhere;font-family:var(--px-font-mono);font-size:var(--px-text-xs)}.muted,#status{color:var(--px-muted-fg);font-size:var(--px-text-xs)}#warnings{padding:0 16px;line-height:1.5}#paging{display:flex;gap:8px;align-items:center;margin-top:12px}@media(max-width:650px){main{grid-template-columns:1fr}}
</style></head><body><header><span id="title">Resource Inspection</span>
<button id="source" class="px-btn" data-variant="ghost" data-size="icon-sm" aria-label="Open source" data-tip="Open source">${icon("pencil")}</button>
<button id="refresh" class="px-btn" data-variant="ghost" data-size="icon-sm" aria-label="Refresh resources" data-tip="Refresh resources">${icon("rotate")}</button></header>
<p id="status" role="status">Loading source...</p><div id="warnings"></div><main><section><h2>Source properties</h2><table><tbody id="properties"></tbody></table></section><section><h2>Resources</h2><div id="resources"></div><div id="paging"><button id="previous" class="px-btn" data-variant="outline" data-size="sm">Previous</button><span id="page"></span><button id="next" class="px-btn" data-variant="outline" data-size="sm">Next</button></div></section></main>
<script nonce="${nonce}" src="${scriptSrc}"></script></body></html>`;
}
