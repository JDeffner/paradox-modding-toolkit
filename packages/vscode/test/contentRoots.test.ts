import { describe, expect, it } from "vitest";
import * as path from "node:path";
import { contentRoots, ownerRoot, writableRoots } from "../src/contentRoots";

describe("contentRoots", () => {
  const modA = path.resolve("/mods/a");
  const modB = path.resolve("/mods/b");
  const dep1 = path.resolve("/deps/first");
  const dep2 = path.resolve("/deps/second");
  const game = path.resolve("/game");
  const cfg = {
    modPath: modA,
    workspaceMods: [modA, modB],
    parentPaths: [dep1, dep2],
    gamePath: game,
  };

  it("returns overlay precedence with modPath first, reversed workspace/parents, then vanilla", () => {
    expect(contentRoots(cfg, { precedence: "overlay" })).toEqual([modA, modB, dep2, dep1, game]);
  });

  it("returns configured order without duplicates", () => {
    expect(contentRoots(cfg, { precedence: "configured" })).toEqual([modA, modB, dep1, dep2, game]);
  });

  it("supports an explicit owner excluding workspace mods from parents", () => {
    const withWsParent = { ...cfg, parentPaths: [modB, dep1, dep2] };
    expect(
      contentRoots(withWsParent, {
        precedence: "overlay",
        owner: modA,
        excludeWorkspaceFromParents: true,
      })
    ).toEqual([modA, dep2, dep1, game]);
  });

  it("can omit gamePath and deduplicates writableRoots", () => {
    expect(contentRoots(cfg, { precedence: "configured", includeGame: false })).toEqual([
      modA,
      modB,
      dep1,
      dep2,
    ]);
    expect(writableRoots(cfg)).toEqual([modA, modB]);
  });

  it("picks the deepest matching owner root", () => {
    const nested = path.join(modA, "submod");
    expect(ownerRoot(path.join(nested, "events/test.txt"), [modA, nested, game])).toBe(nested);
    expect(ownerRoot(path.resolve("/outside/file.txt"), [modA, game])).toBeUndefined();
  });
});
