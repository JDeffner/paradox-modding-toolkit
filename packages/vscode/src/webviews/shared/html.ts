import uiCss from "./ui.css";

export interface WebviewHtmlOptions {
  title: string;
  nonce: string;
  scriptSrc: string;
  body: string;
  /** Page-specific CSS appended after `ui.css` (prefer importing a `.css` file via esbuild text loader). */
  css?: string;
  /** Additional CSP directives joined after `default-src 'none'`, `style-src 'unsafe-inline'`, `script-src 'nonce-...'`. */
  csp?: string[];
  /** Include `ui.css` before page styles (default `true`). */
  includeUiCss?: boolean;
}

/** Shared strict-CSP HTML document shell for webview panels. */
export function webviewHtml(options: WebviewHtmlOptions): string {
  const directives = [
    "default-src 'none'",
    ...(options.csp ?? []),
    "style-src 'unsafe-inline'",
    `script-src 'nonce-${options.nonce}'`,
  ];
  const styles = `${options.includeUiCss === false ? "" : uiCss}${options.css ? `\n${options.css}` : ""}`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${directives.join("; ")}">
<title>${options.title}</title>
<style>${styles}</style>
</head>
<body>${options.body}<script nonce="${options.nonce}" src="${options.scriptSrc}"></script></body>
</html>`;
}
