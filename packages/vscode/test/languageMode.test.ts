import { beforeEach, describe, expect, it, vi } from "vitest";
import * as path from "node:path";
import type * as vscode from "vscode";
import type { PxConfig } from "../src/config";

interface SourceDocument {
  uri: { scheme: string; fsPath: string };
  languageId: string;
}

const host = vi.hoisted(() => ({
  documents: [] as SourceDocument[],
  onOpen: undefined as ((doc: SourceDocument) => Promise<void>) | undefined,
  associations: {} as Record<string, string>,
  update: vi.fn(),
  setLanguage: vi.fn(async (doc: SourceDocument, language: string) => {
    doc.languageId = language;
    return doc;
  }),
}));

vi.mock("vscode", () => ({
  ConfigurationTarget: { Workspace: 2 },
  languages: { setTextDocumentLanguage: host.setLanguage },
  workspace: {
    workspaceFolders: [{ uri: { scheme: "file" } }],
    get textDocuments() {
      return host.documents;
    },
    onDidOpenTextDocument: (callback: (doc: SourceDocument) => Promise<void>) => {
      host.onOpen = callback;
      return { dispose() {} };
    },
    getConfiguration: () => ({
      get: () => host.associations,
      inspect: () => ({ workspaceValue: host.associations }),
      update: host.update,
    }),
  },
}));

import { ensureFileAssociations, wireLanguageDetection } from "../src/languageMode";

const root = path.resolve(".local/testing/language-mode");
const cfg = () =>
  ({
    gameId: "ck3",
    modPath: root,
    gamePath: null,
    parentPaths: [],
    enableForWorkspace: true,
    isCk3Workspace: true,
  }) as unknown as PxConfig;
const context = () => ({ subscriptions: [] }) as unknown as vscode.ExtensionContext;
const source = (file = path.join(root, "gfx/particles/effect.particle2"), languageId = "plaintext") => ({
  uri: { scheme: "file", fsPath: file },
  languageId,
});

beforeEach(() => {
  host.documents = [];
  host.onOpen = undefined;
  host.associations = {};
  host.update.mockReset();
  host.setLanguage.mockClear();
});

describe("particle source language", () => {
  it("switches already-open and newly-opened particle sources to the active game script language", async () => {
    const existing = source();
    host.documents = [existing];
    wireLanguageDetection(context(), cfg);
    expect(existing.languageId).toBe("paradox-ck3");
    const opened = source(path.join(root, "gfx/particles/other.PARTICLE2"), "paradox-vic3");
    await host.onOpen!(opened);
    expect(opened.languageId).toBe("paradox-ck3");
  });

  it("preserves an explicit non-script language", async () => {
    const opened = source(undefined, "json");
    wireLanguageDetection(context(), cfg);
    await host.onOpen!(opened);
    expect(host.setLanguage).not.toHaveBeenCalled();
  });

  it("does not claim unrelated or disabled workspace sources", async () => {
    const config = cfg();
    wireLanguageDetection(context(), () => config);
    await host.onOpen!(source(path.join(root, "../other/effect.particle2")));
    config.enableForWorkspace = false;
    await host.onOpen!(source());
    expect(host.setLanguage).not.toHaveBeenCalled();
  });

  it("adds particle file associations only in a mod workspace and preserves user mappings", async () => {
    await ensureFileAssociations(cfg());
    expect(host.update.mock.calls[0][1]["*.particle2"]).toBe("paradox-ck3");
    host.update.mockClear();
    host.associations = { "*.particle2": "plaintext" };
    await ensureFileAssociations(cfg());
    expect(host.update.mock.calls[0][1]["*.particle2"]).toBe("plaintext");
    host.update.mockClear();
    await ensureFileAssociations({ ...cfg(), isCk3Workspace: false });
    expect(host.update).not.toHaveBeenCalled();
  });
});
