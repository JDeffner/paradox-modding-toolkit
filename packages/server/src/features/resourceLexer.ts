/** Lexical source ranges for mixed shader wrappers and embedded HLSL.
 * No compiler semantics are inferred. Comments and strings own their delimiters. */
export interface ResourceToken {
  kind: "word" | "string" | "comment" | "punctuation";
  text: string;
  start: number;
  end: number;
  closed: boolean;
}

export function lexResource(text: string, shader: boolean): ResourceToken[] {
  const tokens: ResourceToken[] = [];
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (i < text.length) {
    if (/\s/.test(text[i])) {
      i++;
      continue;
    }
    const start = i;
    if (text[i] === '"' || (shader && text[i] === "'")) {
      const quote = text[i++];
      let closed = false;
      while (i < text.length) {
        if (text[i] === "\\") {
          i = Math.min(text.length, i + 2);
          continue;
        }
        if (text[i++] === quote) {
          closed = true;
          break;
        }
      }
      tokens.push({ kind: "string", text: text.slice(start + 1, closed ? i - 1 : i), start, end: i, closed });
    } else if ((!shader && text[i] === "#") || (shader && text.slice(i, i + 2) === "//")) {
      while (i < text.length && text[i] !== "\n") i++;
      tokens.push({ kind: "comment", text: text.slice(start, i), start, end: i, closed: true });
    } else if (shader && text.slice(i, i + 2) === "/*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 2;
      tokens.push({ kind: "comment", text: text.slice(start, i), start, end: i, closed: end >= 0 });
    } else if (/[A-Za-z0-9_.$:/\\-]/.test(text[i])) {
      i++;
      while (
        i < text.length &&
        /[A-Za-z0-9_.$:/\\-]/.test(text[i]) &&
        !(shader && ["//", "/*"].includes(text.slice(i, i + 2)))
      )
        i++;
      tokens.push({ kind: "word", text: text.slice(start, i), start, end: i, closed: true });
    } else {
      i++;
      tokens.push({ kind: "punctuation", text: text[start], start, end: i, closed: true });
    }
  }
  return tokens;
}

export function resourcePairs(tokens: ResourceToken[]): Map<number, number> {
  const pairs = new Map<number, number>();
  const stack: number[] = [];
  const closes: Record<string, string> = { "}": "{", ")": "(", "]": "[" };
  tokens.forEach((token, i) => {
    if (token.kind !== "punctuation") return;
    if (["{", "(", "["].includes(token.text)) stack.push(i);
    else if (closes[token.text] && stack.length) {
      const open = stack[stack.length - 1];
      if (tokens[open].text === closes[token.text]) {
        stack.pop();
        pairs.set(open, i);
        pairs.set(i, open);
      }
    }
  });
  return pairs;
}
