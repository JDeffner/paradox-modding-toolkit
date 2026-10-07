/** Lossless semicolon tables. Offsets refer to the current editor document. */
export interface MapCsvSchema {
  columns: string[];
  header: boolean;
  sentinelId: number;
  kind: "definition" | "adjacency";
  adjacencyTypes: string[];
  defaults?: string[];
}
export interface MapCsvRow {
  line: number;
  start: number;
  end: number;
  contentEnd: number;
  cells: string[];
  protected: boolean;
}
export interface MapCsv {
  rows: MapCsvRow[];
  eol: string;
}
export type MapCsvEdit =
  | { type: "cell"; line: number; column: number; value: string }
  | { type: "delete"; line: number }
  | { type: "add"; cells: string[] };
export interface SourceEdit {
  start: number;
  end: number;
  text: string;
}

export function parseMapCsv(text: string, schema: MapCsvSchema): MapCsv {
  if (text.length > 8 * 1024 * 1024)
    throw new Error("Map tables are limited to 8 MiB. Open this file as text.");
  const rows: MapCsvRow[] = [];
  let start = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  let line = 0;
  let header = schema.header;
  while (start < text.length) {
    const newline = text.indexOf("\n", start);
    const end = newline < 0 ? text.length : newline + 1;
    const contentEnd = newline < 0 ? end : text[newline - 1] === "\r" ? newline - 1 : newline;
    const content = text.slice(start, contentEnd);
    if (content.trim() && !content.trimStart().startsWith("#")) {
      const cells = content.split(";");
      rows.push({
        line,
        start,
        end,
        contentEnd,
        cells,
        protected: header || Number(cells[0]) === schema.sentinelId,
      });
      header = false;
    }
    start = end;
    line++;
  }
  return { rows, eol: text.includes("\r\n") ? "\r\n" : "\n" };
}

function integer(value: string, min: number, max = 2147483647): boolean {
  return (
    /^-?\d+$/.test(value.trim()) &&
    Number.isSafeInteger(Number(value)) &&
    Number(value) >= min &&
    Number(value) <= max
  );
}

export function validateMapRow(cells: string[], schema: MapCsvSchema): string | undefined {
  if (cells.length < schema.columns.length) return `Expected at least ${schema.columns.length} columns.`;
  if (cells.some((value) => /[;\r\n]/.test(value) || value.includes("\0")))
    return "A cell cannot contain semicolons, line breaks or NUL.";
  if (schema.kind === "definition") {
    if (!integer(cells[0], 1)) return "Province ID must be a positive integer.";
    if (cells.slice(1, 4).some((value) => !integer(value, 0, 255)))
      return "Red, green and blue must be integers from 0 to 255.";
  } else {
    if (![0, 1].every((index) => integer(cells[index], 1)))
      return "From and To must be positive province IDs.";
    if (!integer(cells[3], -1)) return "Through must be a province ID or -1.";
    if (![4, 5, 6, 7].every((index) => integer(cells[index], -1)))
      return "Coordinates must be non-negative integers or -1.";
    if (!schema.adjacencyTypes.includes(cells[2].trim()))
      return "Choose an adjacency type verified for this game.";
  }
  return undefined;
}

export function planMapCsvEdit(text: string, schema: MapCsvSchema, edit: MapCsvEdit): SourceEdit {
  const parsed = parseMapCsv(text, schema);
  if (edit.type === "add") {
    const error = validateMapRow(edit.cells, schema);
    if (error) throw new Error(error);
    checkUnique(edit.cells, parsed.rows, schema);
    const sentinel = parsed.rows.find((row) => Number(row.cells[0]) === schema.sentinelId);
    const offset = schema.kind === "adjacency" && sentinel ? sentinel.start : text.length;
    const prefix = offset > 0 && text[offset - 1] !== "\n" && text[offset - 1] !== "\ufeff" ? parsed.eol : "";
    return { start: offset, end: offset, text: prefix + edit.cells.join(";") + parsed.eol };
  }
  const row = parsed.rows.find((candidate) => candidate.line === edit.line);
  if (!row || row.protected) throw new Error("This row is a header or sentinel and cannot be changed here.");
  if (edit.type === "delete") return { start: row.start, end: row.end, text: "" };
  if (!Number.isInteger(edit.column) || edit.column < 0 || edit.column >= row.cells.length)
    throw new Error("Unknown column.");
  const cells = [...row.cells];
  cells[edit.column] = edit.value;
  const error = validateMapRow(cells, schema);
  if (error) throw new Error(error);
  checkUnique(
    cells,
    parsed.rows.filter((candidate) => candidate !== row),
    schema
  );
  const start = row.start + row.cells.slice(0, edit.column).reduce((sum, cell) => sum + cell.length + 1, 0);
  return { start, end: start + row.cells[edit.column].length, text: edit.value };
}

function checkUnique(cells: string[], rows: MapCsvRow[], schema: MapCsvSchema): void {
  if (schema.kind !== "definition") return;
  if (rows.some((row) => Number(row.cells[0]) === Number(cells[0])))
    throw new Error("Province ID already exists.");
  if (
    rows.some(
      (row) =>
        row.cells.length >= 4 && [1, 2, 3].every((index) => Number(row.cells[index]) === Number(cells[index]))
    )
  )
    throw new Error("Province color already exists.");
}

export function assertMapRevision(current: number, expected: unknown): void {
  if (current !== expected) throw new Error("The table changed. Review the refreshed table and try again.");
}

export function mapPixel(
  x: number,
  y: number,
  offsetX: number,
  offsetY: number,
  scale: number,
  width: number,
  height: number
): { x: number; y: number } | undefined {
  if (!Number.isFinite(scale) || scale <= 0) return undefined;
  const px = Math.floor((x - offsetX) / scale);
  const py = Math.floor((y - offsetY) / scale);
  return px >= 0 && py >= 0 && px < width && py < height ? { x: px, y: py } : undefined;
}

export function provinceColorKey(red: number, green: number, blue: number): number {
  return (red << 16) | (green << 8) | blue;
}
