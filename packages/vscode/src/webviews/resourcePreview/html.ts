import pageCss from "./style.css";
import { icon } from "../shared/icons";
import { webviewHtml } from "../shared/html";

export function resourcePreviewHtml(scriptSrc: string, nonce: string, cspSource: string): string {
  return webviewHtml({
    title: "Resource Inspection",
    nonce,
    scriptSrc,
    css: pageCss,
    csp: [`img-src ${cspSource}`],
    body: `<header><span id="title">Resource Inspection</span>
<button id="source" class="px-btn" data-variant="ghost" data-size="icon-sm" aria-label="Open source" data-tip="Open source">${icon("pencil")}</button>
<button id="refresh" class="px-btn" data-variant="ghost" data-size="icon-sm" aria-label="Refresh resources" data-tip="Refresh resources">${icon("rotate")}</button></header>
<p id="status" role="status">Loading source...</p><div id="warnings"></div><main><section><h2>Source properties</h2><table><tbody id="properties"></tbody></table></section><section><h2>Resources</h2><div id="resources"></div><div id="paging"><button id="previous" class="px-btn" data-variant="outline" data-size="sm">Previous</button><span id="page"></span><button id="next" class="px-btn" data-variant="outline" data-size="sm">Next</button></div></section></main>`,
  });
}
