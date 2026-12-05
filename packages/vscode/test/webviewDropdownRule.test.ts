import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const eslint = new ESLint();
async function violations(code: string, filePath = "packages/vscode/src/webviews/shared/dropdown.ts") {
  const [result] = await eslint.lintText(code, { filePath });
  return result.messages.filter((message) => message.ruleId === "px-ui/themed-dropdowns");
}

describe("webview dropdown enforcement", () => {
  it.each([
    'const control = document.createElement("select");',
    'const html = "<select></select>";',
    'const html = `<select id="mode">${label}</select>`;',
    "const html = `<select ${attributes}></select>`;",
  ])("rejects native select creation: %s", async (code) => {
    expect(await violations(code)).toHaveLength(1);
  });

  it("does not mistake comments or dropdown buttons for native controls", async () => {
    expect(await violations("// Never use <select>.\nconst html = `<button>Choose</button>`;")).toEqual([]);
  });

  it("allows only the identified GUI editor backing implementations", async () => {
    const main = "packages/vscode/src/webviews/guiEditor/app/main.ts";
    expect(
      await violations('function dropdownSelect() { return document.createElement("select"); }', main)
    ).toEqual([]);
    expect(
      await violations('function visibleControl() { return document.createElement("select"); }', main)
    ).toHaveLength(1);
    const html = "packages/vscode/src/webviews/guiEditor/html.ts";
    expect(await violations('const html = `<select id="heatmap"></select>`;', html)).toEqual([]);
    expect(await violations('const html = `<select id="mode"></select>`;', html)).toHaveLength(1);
  });
});
