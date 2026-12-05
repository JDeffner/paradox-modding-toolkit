import { describe, expect, it } from "vitest";
import {
  assertMapRevision,
  mapPixel,
  parseMapCsv,
  planMapCsvEdit,
  provinceColorKey,
  type MapCsvSchema,
} from "../src/map/csv";

const definitions: MapCsvSchema = {
  columns: ["ID", "Red", "Green", "Blue", "Name", "Extra"],
  header: false,
  sentinelId: 0,
  kind: "definition",
  adjacencyTypes: [],
};
const adjacencies: MapCsvSchema = {
  columns: ["From", "To", "Type", "Through", "start_x", "start_y", "stop_x", "stop_y", "Comment"],
  header: true,
  sentinelId: -1,
  kind: "adjacency",
  adjacencyTypes: ["sea", "river_large"],
};
const apply = (text: string, change: { start: number; end: number; text: string }): string =>
  text.slice(0, change.start) + change.text + text.slice(change.end);

describe("map CSV source edits", () => {
  it("preserves BOM, CRLF, comments, unknown columns and untouched cell bytes", () => {
    const source = "\ufeff# owner comment\r\n0;0;0;0;x;x;\r\n1; 42;3;128;OLD;x;custom;\r\n\r\n";
    const change = planMapCsvEdit(source, definitions, { type: "cell", line: 2, column: 4, value: "NEW" });
    expect(apply(source, change)).toBe(source.replace("OLD", "NEW"));
    expect(parseMapCsv(source, definitions).rows[0].protected).toBe(true);
  });
  it("uses unsaved current document text and rejects stale revisions", () => {
    const dirty = "1;42;3;128;UNSAVED;x;\n";
    assertMapRevision(4, 4);
    expect(
      apply(dirty, planMapCsvEdit(dirty, definitions, { type: "cell", line: 0, column: 1, value: "43" }))
    ).toBe("1;43;3;128;UNSAVED;x;\n");
    expect(() => assertMapRevision(5, 4)).toThrow("changed");
    expect(() => assertMapRevision(5, "5")).toThrow("changed");
  });
  it("adds before the adjacency sentinel and leaves comments and header intact", () => {
    const source =
      "From;To;Type;Through;start_x;start_y;stop_x;stop_y;Comment\n# note\n-1;-1;;-1;-1;-1;-1;-1;";
    const cells = ["1", "2", "sea", "3", "-1", "-1", "-1", "-1", "Name"];
    expect(apply(source, planMapCsvEdit(source, adjacencies, { type: "add", cells }))).toBe(
      source.replace("-1;-1;;", cells.join(";") + "\n-1;-1;;")
    );
    expect(() => planMapCsvEdit(source, adjacencies, { type: "delete", line: 0 })).toThrow(
      "header or sentinel"
    );
    expect(() => planMapCsvEdit(source, adjacencies, { type: "delete", line: 2 })).toThrow(
      "header or sentinel"
    );
  });
  it("deletes only the requested row and preserves comments", () => {
    const source = "# first\n1;42;3;128;A;x;\n# second\n2;84;6;1;B;x;";
    expect(apply(source, planMapCsvEdit(source, definitions, { type: "delete", line: 1 }))).toBe(
      "# first\n# second\n2;84;6;1;B;x;"
    );
  });
  it("adds a newline after an unterminated row", () => {
    const source = "1;42;3;128;A;x;";
    expect(
      apply(
        source,
        planMapCsvEdit(source, definitions, { type: "add", cells: ["2", "84", "6", "1", "B", "x"] })
      )
    ).toBe(source + "\n2;84;6;1;B;x\n");
  });
  it.each(["-1", "256", "1.2", "NaN", ""])("rejects invalid RGB value %s", (value) => {
    expect(() =>
      planMapCsvEdit("1;42;3;128;A;x;", definitions, { type: "cell", line: 0, column: 1, value })
    ).toThrow("0 to 255");
  });
  it("rejects duplicate IDs/colors, injected rows and short malformed records", () => {
    const source = "1;42;3;128;A;x;\n2;84;6;1;B;x;";
    expect(() =>
      planMapCsvEdit(source, definitions, { type: "cell", line: 1, column: 0, value: "1" })
    ).toThrow("already exists");
    expect(() =>
      planMapCsvEdit(source, definitions, { type: "add", cells: ["3", "42", "3", "128", "C", "x"] })
    ).toThrow("color already exists");
    expect(() =>
      planMapCsvEdit(source, definitions, { type: "cell", line: 1, column: 4, value: "Name;injection" })
    ).toThrow("semicolons");
    expect(() =>
      planMapCsvEdit("1;42", definitions, { type: "cell", line: 0, column: 1, value: "43" })
    ).toThrow("columns");
  });
  it("checks adjacency type and coordinates", () => {
    const source = "From;To;Type;Through;start_x;start_y;stop_x;stop_y;Comment\n1;2;sea;3;-1;-1;5;6;Name";
    expect(() =>
      planMapCsvEdit(source, adjacencies, { type: "cell", line: 1, column: 2, value: "invented" })
    ).toThrow("verified");
    expect(() =>
      planMapCsvEdit(source, adjacencies, { type: "cell", line: 1, column: 4, value: "-2" })
    ).toThrow("Coordinates");
  });
});

describe("map picking", () => {
  it("uses top-left image coordinates after pan and zoom, and excludes outer edges", () => {
    expect(mapPixel(120, 80, 100, 50, 2, 1000, 500)).toEqual({ x: 10, y: 15 });
    expect(mapPixel(99, 80, 100, 50, 2, 1000, 500)).toBeUndefined();
    expect(mapPixel(2100, 80, 100, 50, 2, 1000, 500)).toBeUndefined();
    expect(mapPixel(120, 80, 100, 50, 0, 1000, 500)).toBeUndefined();
    expect(provinceColorKey(42, 3, 128)).toBe(0x2a0380);
  });
});
