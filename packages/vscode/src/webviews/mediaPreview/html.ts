import uiCss from "../shared/ui.css";
import { icon } from "../shared/icons";

export function mediaPreviewHtml(options: { nonce: string; scriptSrc: string; cspSource: string }): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${options.nonce}'; style-src 'unsafe-inline'; font-src ${options.cspSource}; media-src ${options.cspSource}; connect-src ${options.cspSource}">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Media Preview</title>
<style>${uiCss}
body { margin: 0; } #toolbar { display:flex; align-items:center; gap:8px; padding:8px 14px; border-bottom:1px solid var(--px-border); }
#title { margin:0; flex:1; font-size:var(--px-text-sm); overflow-wrap:anywhere; } main { max-width:1100px; margin:auto; padding:20px; }
#status { white-space:pre-wrap; margin:0 0 14px; } #status:empty { display:none; } .muted { color:var(--px-muted-fg); }
#details { display:flex; flex-wrap:wrap; gap:10px 24px; margin:0 0 20px; } #details > div { display:grid; gap:4px; } dt { color:var(--px-muted-fg); font-size:var(--px-text-xs); } dd { margin:0; }
.controls { display:flex; flex-wrap:wrap; align-items:center; gap:12px; margin:16px 0; } .controls label { display:flex; align-items:center; gap:8px; }
#specimen { width:100%; min-height:260px; line-height:1.5; padding:20px; resize:vertical; } audio { display:block; width:100%; margin:16px 0; } video { display:block; max-width:100%; max-height:70vh; margin:auto; }
table { width:100%; border-collapse:collapse; } th,td { text-align:left; padding:8px; border-bottom:1px solid var(--px-border); } th { color:var(--px-muted-fg); font-weight:500; } td:first-child { overflow-wrap:anywhere; }
#filter { flex:1; min-width:160px; } #page { margin-left:auto; } .notice { max-width:75ch; line-height:1.6; }
</style></head><body><header id="toolbar"><h1 id="title">Media Preview</h1><button id="refresh" class="px-btn" data-variant="ghost" data-size="icon-sm" aria-label="Refresh" data-tip="Refresh">${icon("rotate")}</button><button id="cancel" class="px-btn" data-variant="outline" hidden>Cancel</button></header>
<main><p id="status" role="status" aria-live="polite">Loading media…</p><dl id="details"></dl><section id="content"></section></main>
<script nonce="${options.nonce}" src="${options.scriptSrc}"></script></body></html>`;
}
