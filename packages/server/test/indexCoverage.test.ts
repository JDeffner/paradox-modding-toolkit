import { afterEach, describe, expect, it, vi } from "vitest";
import * as fs from "fs";
import fsDefault from "fs";
import * as path from "path";
import { TextDocument } from "vscode-languageserver-textdocument";
import { normalizeIndexingPolicy, shouldIndexFile } from "@px-lsp/protocol/indexingPolicy";
import { loadSchema } from "../src/schema/loader";
import { scanModRootFused } from "../src/index/fusedScan";
import { LazyReferenceScanner } from "../src/index/lazyRefs";
import { ServerData } from "../src/serverData";
import { computeReferenceDiagnostics, computeRequiredLocDiagnostics } from "../src/features/diagnostics";
import { prepareRename, provideRename } from "../src/features/rename";

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});
function fixture(): string {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".local/testing/index-policy-"));
  roots.push(root);
  for (const [file, text] of Object.entries({
    "common/scripted_effects/allowed.txt": "allowed_effect = { helper_effect = yes }",
    "common/scripted_effects/excluded.txt": "hidden_effect = { helper_effect = yes }",
    "gui/excluded.gui": "type excluded_type = widget {}",
    "localization/english/excluded_l_english.yml": 'l_english:\n hidden_loc:0 "Hidden"',
  })) {
    const full = path.join(root, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text);
  }
  return root;
}

describe("partial background index", () => {
  it("filters every group before fused scan reads", async () => {
    fs.mkdirSync(path.join(process.cwd(), ".local/testing"), { recursive: true });
    const root = fixture();
    const policy = normalizeIndexingPolicy({ indexExclude: ["**/excluded*"], indexGroups: { gui: false } });
    const reads: string[] = [];
    const result = await scanModRootFused(root, {
      schema: loadSchema(null),
      source: "mod",
      locLanguage: "english",
      includeFile: (file) => shouldIndexFile(policy, path.relative(root, file)),
      readBatch: async (files) => {
        reads.push(...files.map((file) => path.relative(root, file).replace(/\\/g, "/")));
        return files.map((file) => fs.readFileSync(file, "utf8"));
      },
      superseded: () => false,
      yieldNow: async () => {},
      addReferences: () => {},
      setNamespaces: () => {},
    });
    expect(reads).toEqual(["common/scripted_effects/allowed.txt"]);
    expect(result?.defs.map((def) => def.name)).toContain("allowed_effect");
    expect(result?.defs.map((def) => def.name)).not.toContain("hidden_effect");
  });

  it("lazy references do not read excluded files and reconfigure cached results", async () => {
    const root = fixture();
    const scanner = new LazyReferenceScanner();
    const schema = loadSchema(null);
    scanner.setRoots(
      [{ root, source: "parent" }],
      undefined,
      true,
      schema,
      normalizeIndexingPolicy({ indexExclude: ["**/excluded*"] })
    );
    const read = vi.spyOn(fsDefault, "readFileSync");
    expect(await scanner.lookup("helper_effect")).toHaveLength(1);
    expect(read.mock.calls.some(([file]) => String(file).includes("excluded"))).toBe(false);
    scanner.setRoots([{ root, source: "parent" }], undefined, true, schema, normalizeIndexingPolicy({}));
    expect(await scanner.lookup("helper_effect")).toHaveLength(2);
    scanner.setRoots(
      [{ root, source: "parent" }],
      undefined,
      true,
      schema,
      normalizeIndexingPolicy({ indexGroups: { script: false } })
    );
    expect(await scanner.lookup("helper_effect")).toEqual([]);
  });

  it("suppresses absence diagnostics and rejects both rename phases", () => {
    const data = new ServerData();
    data.modNamespaces.add("test");
    const refs = [
      { name: "test.2", kinds: ["event"], file: "events/a.txt", line: 1, startChar: 2, endChar: 8 },
    ];
    const defs = [
      { name: "trait_test", kind: "trait", file: "common/traits/a.txt", source: "mod" as const, line: 0 },
    ];
    const entry = { path: "common/traits", kind: "trait", requiredLoc: ["$"] };
    expect(computeReferenceDiagnostics(refs, data)).toHaveLength(1);
    expect(computeRequiredLocDiagnostics(defs, entry, data)).toHaveLength(1);
    data.index.coverageLimited = true;
    expect(computeReferenceDiagnostics(refs, data)).toEqual([]);
    expect(computeRequiredLocDiagnostics(defs, entry, data)).toEqual([]);
    const doc = TextDocument.create("file:///coverage-rename.txt", "paradox", 1, "trait_test = {}");
    expect(() => prepareRename(data, doc, { line: 0, character: 2 })).toThrow("complete index");
    expect(() => provideRename(data, doc, { line: 0, character: 2 }, "new_name", () => undefined)).toThrow(
      "complete index"
    );
  });
});
