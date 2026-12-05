import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import { dropdown } from "../src/webviews/shared/dropdown";
import { closePopover } from "../src/webviews/shared/overlay";

let dom: JSDOM;
let button: HTMLButtonElement;
const items = [
  { value: "a", label: "Alpha" },
  { value: "b", label: "Beta" },
];
beforeEach(() => {
  vi.useFakeTimers();
  dom = new JSDOM('<button aria-label="Display mode"></button>');
  vi.stubGlobal("window", dom.window);
  vi.stubGlobal("document", dom.window.document);
  vi.stubGlobal("Event", dom.window.Event);
  dom.window.HTMLElement.prototype.scrollIntoView = () => undefined;
  button = document.querySelector("button")!;
});
afterEach(() => {
  closePopover();
  vi.clearAllTimers();
  vi.useRealTimers();
  dom.window.close();
  vi.unstubAllGlobals();
});

function option(label: string): HTMLElement {
  return [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (row) => row.textContent === label
  )!;
}

describe("shared dropdown", () => {
  it("opens the themed options, shows a chevron, and emits changed choices in order", () => {
    dropdown(button, items, "a");
    const events: string[] = [];
    document.body.addEventListener("input", () => events.push("input"));
    document.body.addEventListener("change", () => events.push("change"));
    expect(button.querySelector("svg.px-icon")).not.toBeNull();
    expect(button.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(button.getAttribute("aria-haspopup")).toBe("listbox");
    button.click();
    expect(document.querySelector('[role="listbox"]')?.getAttribute("aria-label")).toBe("Display mode");
    expect(option("Alpha").getAttribute("aria-selected")).toBe("true");
    option("Beta").click();
    expect(button.value).toBe("b");
    expect(button.textContent).toBe("Beta");
    expect(events).toEqual(["input", "change"]);
    button.click();
    option("Beta").click();
    expect(events).toEqual(["input", "change"]);
  });

  it("uses existing menu keyboard navigation and restores trigger focus", () => {
    dropdown(button, items, "a");
    button.click();
    const list = document.activeElement!;
    list.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    list.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(button.value).toBe("b");
    expect(document.activeElement).toBe(button);
    expect(document.querySelector('[role="listbox"]')).toBeNull();
    button.click();
    button.click();
    expect(document.querySelector('[role="listbox"]')).toBeNull();
  });

  it("keeps valid values and updates labels without change events", () => {
    const control = dropdown(button, items, "b");
    const changed = vi.fn();
    button.addEventListener("change", changed);
    control.setItems([{ value: "b", label: "Updated beta" }]);
    expect(button.value).toBe("b");
    expect(button.textContent).toBe("Updated beta");
    control.setItems(items, "missing");
    expect(button.value).toBe("a");
    control.setValue("b");
    expect(button.textContent).toBe("Beta");
    control.setItems([]);
    expect(button.value).toBe("");
    expect(button.textContent).toBe("");
    expect(changed).not.toHaveBeenCalled();
  });

  it("closes replaced items and rejects stale or disabled choices", () => {
    const control = dropdown(button, items, "a");
    button.click();
    const stale = option("Beta");
    control.setItems(items);
    expect(document.querySelector('[role="listbox"]')).toBeNull();
    stale.click();
    expect(button.value).toBe("a");
    button.click();
    const disabledChoice = option("Beta");
    button.disabled = true;
    disabledChoice.click();
    expect(button.value).toBe("a");
    button.click();
    expect(document.querySelector('[role="listbox"]')).toBeNull();
  });
});
