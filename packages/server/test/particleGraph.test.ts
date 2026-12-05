import { describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { devPath } from "../../../scripts/devPaths";
import {
  applyParticleEdits,
  editParticleGraph,
  editParticleLayout,
  particleTemplates,
  readParticleGraph,
  readParticleLayout,
} from "../src/particles/graph";

// Structural spellings and node shapes from installed radians_to_degrees.compound.
const source =
  "\uFEFF# graph comment\r\nmax_particles=50\r\ngraph={ nodes={\r\n" +
  'pdxns:values:Float={ id=0 node={ value=180.000000 future={ item="keep" } } inputs={} } # keep next to value\r\n' +
  "pdxns:values:Float={ id=1 node={ value=2.000000 } inputs={} }\r\n" +
  'pdxns:math:DivF={ id=2 node={} inputs={ link={ pin_id="dividend" linked_node=0 linked_pin="value" # link comment\r\n future=yes } link={ pin_id="divisor" linked_node=1 linked_pin="value" } } }\r\n' +
  "future_metadata={ opaque=yes }\r\n} }\r\n# final comment\r\n";
const edit = (mutation: Parameters<typeof editParticleGraph>[1], text = source): string =>
  applyParticleEdits(text, editParticleGraph(text, mutation, particleTemplates(source)));

describe("particle source editing", () => {
  it("keeps a no-op byte-identical, including BOM, CRLF and unknown metadata", () => {
    expect(edit({ type: "property", id: 0, path: [0], value: "180.000000" })).toBe(source);
  });
  it("changes only the selected literal span", () => {
    expect(edit({ type: "property", id: 0, path: [0], value: "90.000000" })).toBe(
      source.replace("180.000000", "90.000000")
    );
  });
  it("retargets a link without removing its unknown fields or comments", () => {
    const result = edit({ type: "link", id: 2, pin: "dividend", node: 1, output: "value" });
    expect(result).toBe(source.replace('pin_id="dividend" linked_node=0', 'pin_id="dividend" linked_node=1'));
  });
  it("disconnects and reconnects an observed input", () => {
    const disconnected = edit({ type: "unlink", id: 2, pin: "divisor" });
    expect(readParticleGraph(disconnected).nodes[2].links).toHaveLength(1);
    const connected = edit({ type: "link", id: 2, pin: "divisor", node: 0, output: "value" }, disconnected);
    expect(readParticleGraph(connected).nodes[2].links).toContainEqual({
      pin: "divisor",
      node: 0,
      output: "value",
    });
  });
  it("duplicates with a new ID and preserves the node payload", () => {
    const result = edit({ type: "duplicate", id: 0 });
    expect(readParticleGraph(result).nodes.map((node) => node.id)).toEqual([0, 1, 2, 3]);
    expect(result.match(/future=\{ item="keep" \}/g)).toHaveLength(2);
    expect(result).toContain("future_metadata={ opaque=yes }");
  });
  it("adds a template without importing foreign graph connections", () => {
    const result = edit({ type: "add", template: "pdxns:math:DivF" });
    expect(readParticleGraph(result).nodes[3].links).toEqual([]);
  });
  it("deletes inbound references with the node while retaining unrelated links", () => {
    const graph = readParticleGraph(edit({ type: "delete", id: 0 }));
    expect(graph.nodes.map((node) => node.id)).toEqual([1, 2]);
    expect(graph.nodes[1].links).toEqual([{ pin: "divisor", node: 1, output: "value" }]);
  });
  it("rejects absent IDs, duplicate IDs, malformed source and unobserved pins", () => {
    expect(() => readParticleGraph(source.replace("id=1", "id=0"))).toThrow("Duplicate node ID");
    expect(() => readParticleGraph(source.replace("linked_node=0", "linked_node=999"))).toThrow(
      "absent node"
    );
    expect(() => readParticleGraph("graph={nodes={")).toThrow("Malformed");
    expect(() => edit({ type: "link", id: 2, pin: "guessed", node: 0, output: "value" })).toThrow("observed");
    expect(() => edit({ type: "property", id: 0, path: [0], value: "2 extra=yes" })).toThrow("literal");
    expect(() => edit({ type: "property", id: 0, path: [0], value: "no" })).toThrow("number");
    expect(() => edit({ type: "property", id: 0, path: [0], value: "2 # comment" })).toThrow("trailing");
  });
  it("updates compound interface references when a pin is renamed", () => {
    const compound =
      'compound_node={id="test" node_context=3 graph={nodes={' +
      'pdxns:common:GraphInterface={id=0 node={output_pins={pin={name="Radians" display_text="Radians" type="Float"}}} inputs={}}' +
      'pdxns:math:MulF={id=1 node={} inputs={link={pin_id="factor1" linked_node=0 linked_pin="Radians"}}}' +
      "}}}";
    const result = edit({ type: "property", id: 0, path: [0, 0, 0], value: '"Angle"' }, compound);
    const graph = readParticleGraph(result);
    expect(graph.compound).toBe(true);
    expect(graph.nodes[0].outputs).toEqual(["Angle"]);
    expect(graph.nodes[1].links[0].output).toBe("Angle");
    expect(result).toContain('display_text="Radians"');
  });
  it("updates PascalCase compound OutputPins and InputPins references on rename", () => {
    const compound =
      'compound_node={Id="test" NodeContext=3 Graph={Nodes={' +
      'pdxns:common:GraphInterface={Id=0 Node={OutputPins={Pin={Name="Radians" DisplayText="Radians" Type="Float"}}} Inputs={}}' +
      'pdxns:math:MulF={Id=1 Node={InputPins={Pin={Name="Factor" Type="Float"}}} Inputs={Link={PinId="Factor" LinkedNode=0 LinkedPin="Radians"}}}' +
      "}}}";
    const renamedOut = edit({ type: "property", id: 0, path: [0, 0, 0], value: '"Angle"' }, compound);
    expect(renamedOut).toContain('LinkedPin="Angle"');
    expect(renamedOut).not.toContain('LinkedPin="Radians"');
    const outGraph = readParticleGraph(renamedOut);
    expect(outGraph.nodes[0].outputs).toEqual(["Angle"]);
    expect(outGraph.nodes[1].links[0].output).toBe("Angle");

    const renamedIn = edit({ type: "property", id: 1, path: [0, 0, 0], value: '"Scale"' }, renamedOut);
    expect(renamedIn).toContain('PinId="Scale"');
    const inGraph = readParticleGraph(renamedIn);
    expect(inGraph.nodes[1].inputs).toEqual(["Scale"]);
    expect(inGraph.nodes[1].links[0].pin).toBe("Scale");
  });
  it("rejects self-loops and multi-node cycles when linking nodes", () => {
    const cyclicSource =
      "graph={nodes={" +
      'pdxns:math:AddF={id=0 node={input_pins={pin={name="a"}} output_pins={pin={name="out"}}} inputs={}}' +
      'pdxns:math:AddF={id=1 node={input_pins={pin={name="a"}} output_pins={pin={name="out"}}} inputs={link={pin_id="a" linked_node=0 linked_pin="out"}}}' +
      'pdxns:math:AddF={id=2 node={input_pins={pin={name="a"}} output_pins={pin={name="out"}}} inputs={link={pin_id="a" linked_node=1 linked_pin="out"}}}' +
      "}}";
    expect(() => edit({ type: "link", id: 0, pin: "a", node: 0, output: "out" }, cyclicSource)).toThrow(
      "cycle"
    );
    expect(() => edit({ type: "link", id: 0, pin: "a", node: 2, output: "out" }, cyclicSource)).toThrow(
      "cycle"
    );
  });
  it("preserves numeric vector dimensions and component types", () => {
    const vector = source.replace("value=180.000000", "value={ 1 2 3 }");
    expect(() => edit({ type: "property", id: 0, path: [0], value: "{ 1 2 }" }, vector)).toThrow(
      "component count"
    );
    expect(() => edit({ type: "property", id: 0, path: [0], value: "{ 1 bad 3 }" }, vector)).toThrow(
      "finite numbers"
    );
    expect(edit({ type: "property", id: 0, path: [0], value: "{ 3 2 1 }" }, vector)).toContain(
      "value={ 3 2 1 }"
    );
  });
});

describe("particle companion layouts", () => {
  const layout =
    '\uFEFF# layout\r\nNodeEditorMeta={ View={ Position={ -5 6 } Zoom=0.5 } Nodes={ 0={ Position={ 1 2 } Name="keep" # position comment\r\n unknown=yes } } Groups={ future=yes } }\r\n';
  it("preserves view, names, groups, unknown fields and comments when moving", () => {
    const result = applyParticleEdits(layout, editParticleLayout(layout, 0, { x: 20, y: 30 }));
    expect(result).toBe(layout.replace("Position={ 1 2 }", "Position={ 20 30 }"));
    expect(readParticleLayout(result).positions[0]).toEqual({ x: 20, y: 30 });
  });
  it("creates missing metadata and removes only one layout node", () => {
    expect(
      readParticleLayout(applyParticleEdits("# keep\n", editParticleLayout("# keep\n", 3, { x: 2, y: 4 })))
        .positions[3]
    ).toEqual({ x: 2, y: 4 });
    const deleted = applyParticleEdits(layout, editParticleLayout(layout, 0, null));
    expect(readParticleLayout(deleted).positions).toEqual({});
    expect(deleted).toContain("Groups={ future=yes }");
  });
  it("rejects malformed coordinates and duplicate layout IDs", () => {
    expect(() => editParticleLayout(layout, 0, { x: NaN, y: 2 })).toThrow("Invalid node position");
    expect(() =>
      readParticleLayout("NodeEditorMeta={Nodes={0={Position={1 2}} 0={Position={3 4}}}}")
    ).toThrow("Duplicate layout");
  });
});

const game = devPath("gamePath");
it.skipIf(!game)("reads and edits installed particle/compound graphs without modifying the game", () => {
  const files = [
    "gfx/particles/weapon_impact_1.particle2",
    "gfx/particles/candle_glow.particle2",
    "gfx/compound_nodes/radians_to_degrees.compound",
  ];
  for (const name of files) {
    const text = fs.readFileSync(path.join(game!, name), "utf8");
    const graph = readParticleGraph(text);
    expect(graph.nodes.length).toBeGreaterThan(0);
    const node = graph.nodes.find((item) => item.properties.length)!;
    expect(
      applyParticleEdits(
        text,
        editParticleGraph(text, {
          type: "property",
          id: node.id,
          path: node.properties[0].path,
          value: node.properties[0].value,
        })
      )
    ).toBe(text);
    const duplicated = applyParticleEdits(text, editParticleGraph(text, { type: "duplicate", id: node.id }));
    expect(readParticleGraph(duplicated).nodes).toHaveLength(graph.nodes.length + 1);
  }
  const layout = fs.readFileSync(path.join(game!, "gfx/particles/weapon_impact_1.editordata"), "utf8");
  expect(Object.keys(readParticleLayout(layout).positions).length).toBeGreaterThan(50);
});
