import pageCss from "./style.css";
import { icon } from "../shared/icons";
import { webviewHtml } from "../shared/html";

export function mediaPreviewHtml(options: { nonce: string; scriptSrc: string; cspSource: string }): string {
  return webviewHtml({
    title: "Media Preview",
    nonce: options.nonce,
    scriptSrc: options.scriptSrc,
    css: pageCss,
    csp: [
      `font-src ${options.cspSource}`,
      `media-src ${options.cspSource}`,
      `connect-src ${options.cspSource}`,
    ],
    body: `<header id="toolbar"><h1 id="title">Media Preview</h1><button id="refresh" class="px-btn" data-variant="ghost" data-size="icon-sm" aria-label="Refresh" data-tip="Refresh">${icon("rotate")}</button><button id="cancel" class="px-btn" data-variant="outline" hidden>Cancel</button></header>
<main><p id="status" role="status" aria-live="polite">Loading media…</p><dl id="details"></dl><section id="content"></section></main>`,
  });
}
