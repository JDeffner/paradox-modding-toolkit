import { describe, expect, it, vi } from "vitest";
import { LazyTool } from "../src/lazyTool";

describe("on-demand tool loading", () => {
  it("does no work until requested and shares preloading with simultaneous opens", async () => {
    const initialize = vi.fn(async () => ({ open: vi.fn() }));
    const tool = new LazyTool(initialize);
    expect(initialize).not.toHaveBeenCalled();
    const preload = tool.load();
    const opened = tool.load();
    expect(opened).toBe(preload);
    expect(await opened).toBe(await tool.load());
    expect(initialize).toHaveBeenCalledTimes(1);
    expect((await opened).open).not.toHaveBeenCalled();
  });

  it("reports failed loads and permits an explicit retry", async () => {
    const initialize = vi.fn().mockRejectedValueOnce(new Error("Missing tool bundle")).mockResolvedValue({});
    const tool = new LazyTool(initialize);
    await expect(tool.load()).rejects.toThrow("Missing tool bundle");
    await expect(tool.load()).resolves.toEqual({});
    expect(initialize).toHaveBeenCalledTimes(2);
  });
});
