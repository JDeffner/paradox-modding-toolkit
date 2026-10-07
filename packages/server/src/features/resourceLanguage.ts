/** On-demand text intelligence for resource configuration and mixed shader files.
 * Paths are resolved from live overlays. New formats never require an install scan. */
import * as fs from "fs";
import * as path from "path";
import { URI } from "vscode-uri";
import {
  CompletionItemKind,
  SymbolKind,
  type DocumentLink,
  type DocumentSymbol,
  type FoldingRange,
  type FormattingOptions,
  type Location,
  type Position,
  type TextEdit,
  type Hover,
} from "vscode-languageserver/node";
import type { TextDocument } from "vscode-languageserver-textdocument";
import type { ParadoxSettings } from "@px-lsp/protocol/protocol";
import { activeProfile } from "../games/active";
import type { ServerData } from "../serverData";
import { assetRoots } from "./assetPaths";
import { provideDocumentSymbols } from "./symbols";
import { provideFoldingRanges } from "./folding";
import { provideFormattingEdits } from "./formatting";
import type { CompletionResult } from "./completion";
import { lexResource, resourcePairs, type ResourceToken } from "./resourceLexer";

export function isShaderDocument(doc: TextDocument): boolean {
  return doc.languageId === "paradox-shader";
}

export function isResourceDocument(doc: TextDocument): boolean {
  return doc.languageId === "paradox-resource";
}

function supported(doc: TextDocument): boolean {
  return (
    activeProfile().fileTools?.textExtensions.includes(
      path.extname(URI.parse(doc.uri).fsPath).toLowerCase()
    ) ?? false
  );
}

function tokens(doc: TextDocument): ResourceToken[] {
  return lexResource(doc.getText(), isShaderDocument(doc));
}

function range(doc: TextDocument, token: Pick<ResourceToken, "start" | "end">) {
  return { start: doc.positionAt(token.start), end: doc.positionAt(token.end) };
}

function hit(doc: TextDocument, position: Position) {
  const offset = doc.offsetAt(position);
  return tokens(doc).find((token) => offset >= token.start && offset < token.end);
}

function directories(settings: ParadoxSettings, doc: TextDocument) {
  const roots = assetRoots(settings);
  const directory = path.dirname(URI.parse(doc.uri).fsPath);
  const owner = roots.find(({ root }) => {
    const rel = path.relative(root, directory);
    return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
  });
  const local = owner
    ? roots.map(({ root, label }) => ({ root: path.join(root, path.relative(owner.root, directory)), label }))
    : [{ root: directory, label: "relative" }];
  return { roots, local };
}

/** Includes map_data and engine include directories, with mod-first overlays. */
export function resolveResourcePath(
  settings: ParadoxSettings,
  doc: TextDocument,
  value: string
): string | null {
  const relative = value.replace(/\\/g, "/");
  if (
    !relative ||
    path.isAbsolute(relative) ||
    /^[A-Za-z]:/.test(relative) ||
    relative.split("/").includes("..")
  )
    return null;
  const { roots, local } = directories(settings, doc);
  // A path starting with a content-root folder is root-relative. Other paths
  // (shader includes and default.map names) are relative to their source file.
  const rooted =
    relative.includes("/") &&
    roots.some(({ root }) => {
      try {
        return fs.statSync(path.join(root, relative.split("/")[0])).isDirectory();
      } catch {
        return false;
      }
    });
  for (const { root } of rooted ? roots : local) {
    const target = path.join(root, relative);
    try {
      if (fs.statSync(target).isFile() || fs.statSync(target).isDirectory()) return target;
    } catch {
      /* absent overlay */
    }
  }
  return null;
}

function filename(token: ResourceToken): boolean {
  return (token.kind === "word" || token.kind === "string") && /\.[A-Za-z0-9]+$/.test(token.text);
}

export function provideResourceLinks(doc: TextDocument, settings: ParadoxSettings): DocumentLink[] {
  if (!supported(doc)) return [];
  return tokens(doc)
    .filter(filename)
    .flatMap((token) => {
      const target = resolveResourcePath(settings, doc, token.text);
      return target ? [{ range: range(doc, token), target: URI.file(target).toString() }] : [];
    });
}

export function provideResourceDefinition(
  doc: TextDocument,
  position: Position,
  settings: ParadoxSettings,
  data?: ServerData
): Location[] {
  if (!supported(doc)) return [];
  const token = hit(doc, position);
  if (!token || token.kind === "comment" || token.kind === "punctuation") return [];
  if (filename(token)) {
    const target = resolveResourcePath(settings, doc, token.text);
    if (target)
      return [
        {
          uri: URI.file(target).toString(),
          range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
        },
      ];
  }
  if (path.extname(URI.parse(doc.uri).fsPath).toLowerCase() === ".modifierpack" && data) {
    const before = doc.getText().slice(0, token.start);
    const field = /([\w]+)\s*=\s*$/.exec(before)?.[1];
    const kind = field && activeProfile().fileTools?.modifierAnimationFields[field];
    if (kind) {
      const definitions = data.index.lookupAll(token.text).filter((def) => def.kind === kind);
      const source = ["mod", "parent", "vanilla"].find((name) =>
        definitions.some((def) => def.source === name)
      );
      return definitions
        .filter((def) => def.source === source)
        .map((def) => ({
          uri: URI.file(def.file).toString(),
          range: { start: { line: def.line, character: 0 }, end: { line: def.line, character: 0 } },
        }));
    }
  }
  return provideResourceSymbols(doc)
    .filter((symbol) => symbol.name === token.text)
    .map((symbol) => ({ uri: doc.uri, range: symbol.selectionRange }));
}

export function provideResourceHover(
  doc: TextDocument,
  position: Position,
  settings: ParadoxSettings
): Hover | null {
  if (!supported(doc)) return null;
  const token = hit(doc, position);
  if (!token || !filename(token)) return null;
  const target = resolveResourcePath(settings, doc, token.text);
  return target
    ? { range: range(doc, token), contents: { kind: "plaintext", value: `${token.text}\n${target}` } }
    : null;
}

export function provideResourceCompletion(
  doc: TextDocument,
  position: Position,
  settings: ParadoxSettings
): CompletionResult {
  if (!supported(doc)) return { isIncomplete: false, items: [] };
  const offset = doc.offsetAt(position);
  const all = tokens(doc);
  const token = all.find((entry) => offset >= entry.start && offset <= entry.end);
  if (token?.kind === "comment") return { isIncomplete: false, items: [] };
  const line = doc.getText().slice(doc.offsetAt({ line: position.line, character: 0 }), offset);
  const match = /(?:=\s*|["'])([A-Za-z0-9_./\\-]*)$/.exec(line);
  if (match) {
    const prefix = match[1].replace(/\\/g, "/");
    if (prefix.split("/").includes("..")) return { isIncomplete: false, items: [] };
    const slash = prefix.lastIndexOf("/");
    const parent = slash < 0 ? "" : prefix.slice(0, slash);
    const partial = prefix.slice(slash + 1).toLowerCase();
    const { roots, local } = directories(settings, doc);
    const seen = new Set<string>();
    const items: CompletionResult["items"] = [];
    for (const { root, label } of slash < 0 ? local : [...roots, ...local]) {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(path.join(root, parent), { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.name.toLowerCase().startsWith(partial) || seen.has(entry.name.toLowerCase())) continue;
        seen.add(entry.name.toLowerCase());
        items.push({
          label: entry.name,
          detail: label,
          kind: entry.isDirectory() ? CompletionItemKind.Folder : CompletionItemKind.File,
          textEdit: {
            range: { start: doc.positionAt(offset - partial.length), end: position },
            newText: entry.name + (entry.isDirectory() ? "/" : ""),
          },
        });
      }
    }
    return { isIncomplete: true, items };
  }
  if (token?.kind === "string") return { isIncomplete: false, items: [] };
  const prefix = /[A-Za-z_][\w]*$/.exec(line)?.[0] ?? "";
  return {
    isIncomplete: false,
    items: [
      ...new Set(
        all
          .filter((entry) => entry.kind === "word" && /^[A-Za-z_][\w]*$/.test(entry.text))
          .map((entry) => entry.text)
      ),
    ]
      .filter((name) => name.startsWith(prefix))
      .map((name) => ({
        label: name,
        kind: CompletionItemKind.Variable,
        detail: "Observed in this document",
      })),
  };
}

export function provideResourceSymbols(doc: TextDocument): DocumentSymbol[] {
  if (!supported(doc)) return [];
  if (!isShaderDocument(doc)) return provideDocumentSymbols(doc);
  const all = tokens(doc).filter((token) => token.kind !== "comment");
  const pairs = resourcePairs(all);
  const symbols: DocumentSymbol[] = [];
  all.forEach((token, i) => {
    if (token.text !== "{" || token.kind !== "punctuation") return;
    const close = pairs.get(i);
    if (close === undefined) return;
    let name = all[i - 1];
    let kind: DocumentSymbol["kind"] = SymbolKind.Object;
    if (name?.text === "=") name = all[i - 2];
    else if (name?.text === ")") {
      const open = pairs.get(i - 1);
      if (open === undefined) return;
      name = all[open - 1];
      kind = SymbolKind.Function;
      if (name && ["if", "for", "while", "switch"].includes(name.text)) return;
    }
    if (!name || name.kind !== "word" || !/^[A-Za-z_][\w]*$/.test(name.text)) return;
    symbols.push({
      name: name.text,
      kind,
      selectionRange: range(doc, name),
      range: range(doc, { start: name.start, end: all[close].end }),
    });
  });
  return symbols;
}

export function provideResourceFolding(doc: TextDocument): FoldingRange[] {
  if (!supported(doc)) return [];
  if (!isShaderDocument(doc)) return provideFoldingRanges(doc);
  const all = tokens(doc);
  const pairs = resourcePairs(all);
  const ranges: FoldingRange[] = [];
  for (const [open, close] of pairs) {
    if (close <= open || all[open].text !== "{") continue;
    const startLine = doc.positionAt(all[open].start).line;
    const endLine = doc.positionAt(all[close].start).line - 1;
    if (endLine > startLine) ranges.push({ startLine, endLine });
  }
  for (const token of all.filter((entry) => entry.kind === "comment")) {
    const startLine = doc.positionAt(token.start).line;
    const endLine = doc.positionAt(token.end).line;
    if (endLine > startLine) ranges.push({ startLine, endLine, kind: "comment" });
  }
  return ranges;
}

/** HLSL/preprocessor indentation needs a shader formatter. Do not rewrite it as script. */
export function provideResourceFormatting(doc: TextDocument, options?: FormattingOptions): TextEdit[] {
  return supported(doc) && !isShaderDocument(doc) ? provideFormattingEdits(doc, options) : [];
}
