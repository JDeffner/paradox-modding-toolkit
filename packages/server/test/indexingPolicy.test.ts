import { describe, expect, it } from "vitest";
import {
  normalizeIndexingPolicy,
  shouldIndexFile,
  isIndexCoverageLimited,
  indexingGroupForExtension,
} from "@px-lsp/protocol/indexingPolicy";
import { readSettings, resolveSettings } from "../src/settings";
import { createIndexCacheIdentity } from "../src/index/cacheIdentity";
import { resolveProfile } from "../src/games/registry";

describe("background indexing policy", () => {
  it("keeps existing formats enabled and new text formats on demand", () => {
    const policy = normalizeIndexingPolicy({});
    for (const file of [
      "events/a.txt",
      "localization/english/a_l_english.yml",
      "gui/a.gui",
      "gfx/models/a.asset",
    ])
      expect(shouldIndexFile(policy, file)).toBe(true);
    for (const file of ["gfx/a.particle", "map/a.csv", "gfx/a.gfx", "../outside.txt"])
      expect(shouldIndexFile(policy, file)).toBe(false);
    expect(isIndexCoverageLimited(policy)).toBe(false);
  });

  it("normalizes root-relative exclusion globs and supports basename patterns", () => {
    const policy = normalizeIndexingPolicy({
      indexExclude: [" ./events\\** ", "events/**", "", "*_scratch.txt"],
    });
    expect(policy.exclude).toEqual(["*_scratch.txt", "events/**"]);
    expect(shouldIndexFile(policy, "events/nested/a.txt")).toBe(false);
    expect(shouldIndexFile(policy, "common/traits/a_scratch.txt")).toBe(false);
    expect(shouldIndexFile(policy, "common/traits/a.txt")).toBe(true);
    expect(isIndexCoverageLimited(policy)).toBe(true);
  });

  it("preserves the indexAssets false contract", () => {
    const policy = normalizeIndexingPolicy({
      indexAssets: false,
      indexGroups: { assets: true, script: false },
    });
    expect(shouldIndexFile(policy, "gfx/a.asset")).toBe(false);
    expect(shouldIndexFile(policy, "events/a.txt")).toBe(false);
    expect(shouldIndexFile(policy, "gui/a.gui")).toBe(true);
  });

  it("validates group settings and normalizes resolved patterns", () => {
    expect(readSettings({ indexGroups: { gui: false }, indexExclude: ["./gui\\**"] })).toEqual({
      indexGroups: { gui: false },
      indexExclude: ["./gui\\**"],
    });
    expect(resolveSettings({ indexExclude: ["./gui\\**"] }, null).indexExclude).toEqual(["gui/**"]);
    for (const indexGroups of [[], null, { script: "false" }, { unknown: true }])
      expect(readSettings({ indexGroups })).toBeUndefined();
  });

  it.each(["ck3", "vic3", "eu5"])("classifies %s schema formats without game-specific branches", (game) => {
    const profile = resolveProfile(game);
    expect(profile.schema.length).toBeGreaterThan(0);
    for (const entry of profile.schema) expect(indexingGroupForExtension(entry.ext ?? ".txt")).toBeDefined();
  });

  it("separates caches when exclusions or groups change", () => {
    const entries = resolveProfile("ck3").schema;
    const identity = (settings: Parameters<typeof normalizeIndexingPolicy>[0]) =>
      createIndexCacheIdentity("/game", entries, normalizeIndexingPolicy(settings));
    expect(identity({}).schemaHash).not.toBe(identity({ indexExclude: ["events/**"] }).schemaHash);
    expect(identity({}).schemaHash).not.toBe(identity({ indexGroups: { gui: false } }).schemaHash);
    expect(identity({ indexExclude: ["./events\\**"] })).toEqual(identity({ indexExclude: ["events/**"] }));
  });
});
