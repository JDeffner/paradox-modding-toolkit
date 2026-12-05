/** Source-derived resource inspection. No shader or game simulation is implied. */
import { parseScript, walkStatements } from "@px-lsp/server/parser";
import { lexResource } from "@px-lsp/server/features/resourceLexer";

export interface InspectedReference {
  value: string;
  line: number;
  kind: "path" | "animation";
  field?: string;
}
export interface InspectedProperty {
  name: string;
  value: string;
  line: number;
}
export interface ResourceInspection {
  properties: InspectedProperty[];
  references: InspectedReference[];
  warnings: string[];
}

export function inspectResource(
  text: string,
  shader: boolean,
  animationFields: readonly string[] = []
): ResourceInspection {
  const properties: InspectedProperty[] = [];
  const references: InspectedReference[] = [];
  const warnings: string[] = [];
  const line = (offset: number) => text.slice(0, offset).split("\n").length - 1;
  const lexical = lexResource(text, shader);
  const seen = new Set<string>();
  const add = (value: string, offset: number, kind: InspectedReference["kind"], field?: string) => {
    const key = `${kind}:${field ?? ""}:${value}`;
    if (seen.has(key)) return;
    seen.add(key);
    if (references.length < 200)
      references.push({ value, line: line(offset), kind, ...(field ? { field } : {}) });
  };
  for (const token of lexical) {
    if (
      (token.kind === "string" || (!shader && token.kind === "word")) &&
      !token.text.startsWith("event:/") &&
      /(?:\.[A-Za-z][A-Za-z0-9]{1,8}$|[/\\])/.test(token.text)
    )
      add(token.text, token.start, "path");
    if (!token.closed) warnings.push(`Unclosed ${token.kind} at line ${line(token.start) + 1}.`);
  }
  if (shader) {
    const code = lexical.filter((token) => token.kind !== "comment");
    for (let i = 0; i < code.length; i++) {
      const token = code[i];
      if (token.text === "Effect" && code[i + 1]?.kind === "word" && code[i + 2]?.text === "{")
        properties.push({ name: "Effect", value: code[i + 1].text, line: line(token.start) });
      if (
        token.kind === "word" &&
        code[i + 1]?.text === "=" &&
        code[i + 2] &&
        ["word", "string"].includes(code[i + 2].kind)
      )
        properties.push({ name: token.text, value: code[i + 2].text, line: line(token.start) });
      if (properties.length >= 400) break;
    }
    warnings.push(
      "Shader inspection shows source declarations and includes. It does not compile or render the game shader."
    );
  } else {
    const parsed = parseScript(text);
    walkStatements(parsed.root, (statement, ancestors) => {
      if (statement.kind !== "assignment" || !statement.value) return;
      const name = [
        ...ancestors.filter((entry) => entry.kind === "assignment").map((entry) => entry.key.text),
        statement.key.text,
      ].join(" / ");
      if (statement.value.kind === "scalar") {
        if (properties.length < 400)
          properties.push({ name, value: statement.value.text, line: line(statement.key.range.start) });
        if (animationFields.includes(statement.key.text))
          add(statement.value.text, statement.value.range.start, "animation", statement.key.text);
      } else if (
        statement.value.kind === "block" &&
        statement.value.statements.every((entry) => entry.kind === "value" && entry.value.kind === "scalar")
      ) {
        if (properties.length < 400)
          properties.push({
            name,
            value: statement.value.statements
              .map((entry) => (entry.value?.kind === "scalar" ? entry.value.text : ""))
              .join(" "),
            line: line(statement.key.range.start),
          });
      }
    });
  }
  if (properties.length >= 400 || references.length >= 200)
    warnings.push(
      "This page shows up to 400 properties and 200 distinct resource references. Open the source for all content."
    );
  return { properties, references, warnings };
}

export class PreviewRevision {
  private value = 0;
  private closed = false;
  next(): number {
    return ++this.value;
  }
  current(revision: number): boolean {
    return !this.closed && revision === this.value;
  }
  dispose(): void {
    this.closed = true;
    this.value++;
  }
}
