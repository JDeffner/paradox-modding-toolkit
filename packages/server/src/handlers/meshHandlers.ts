import * as path from "path";
import type { Connection, TextDocuments } from "vscode-languageserver/node";
import type { TextDocument } from "vscode-languageserver-textdocument";
import { URI } from "vscode-uri";
import type { ParadoxSettings } from "@px-lsp/protocol/protocol";
import { meshPreviewRequest, meshUsagesRequest, type MeshPreviewParams } from "@px-lsp/protocol/meshPreview";
import type { ServerData } from "../serverData";
import {
  computeMeshPreview,
  computeMeshUsages,
  readBoundedText,
  type MeshSceneDependencies,
} from "../mesh/scene";

export interface MeshHandlerContext {
  getSettings(): ParadoxSettings;
  data: ServerData;
  documents: TextDocuments<TextDocument>;
  flushModFileChanges(): void;
}

export function createMeshSceneDependencies(ctx: MeshHandlerContext): MeshSceneDependencies {
  return {
    settings: ctx.getSettings(),
    index: ctx.data.index,
    refIndex: ctx.data.refIndex,
    openAssets: () =>
      ctx.documents
        .all()
        .filter((doc) => doc.uri.toLowerCase().endsWith(".asset"))
        .map((doc) => ({ uri: doc.uri, text: doc.getText() })),
    readText: async (file, maxBytes = 8 * 1024 * 1024) => {
      const uri = URI.file(file).toString();
      const open =
        ctx.documents.get(uri) ??
        ctx.documents.all().find((doc) => {
          const docUri = URI.parse(doc.uri);
          if (docUri.scheme !== "file") return false;
          const docFile = path.resolve(docUri.fsPath);
          const requestedFile = path.resolve(file);
          return process.platform === "win32"
            ? docFile.toLowerCase() === requestedFile.toLowerCase()
            : docFile === requestedFile;
        });
      return open ? open.getText() : readBoundedText(file, maxBytes, "Preview source");
    },
  };
}

export function registerMeshHandlers(connection: Connection, ctx: MeshHandlerContext): void {
  connection.onRequest(meshPreviewRequest, (params: MeshPreviewParams) => {
    ctx.flushModFileChanges();
    return computeMeshPreview(params, createMeshSceneDependencies(ctx));
  });
  connection.onRequest(meshUsagesRequest, (params: MeshPreviewParams) => {
    ctx.flushModFileChanges();
    return computeMeshUsages(params, createMeshSceneDependencies(ctx));
  });
}
