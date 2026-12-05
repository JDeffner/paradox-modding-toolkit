import { parseScript, type AssignmentNode, type BlockNode, type RootNode } from "../parser";

import type {
  ParticleGraphNode,
  ParticleGraph,
  ParticleLayout,
  ParticlePosition,
  ParticleMutation,
  ParticleTemplate,
  SourceEdit,
} from "./types";
export type { ParticleTemplate, SourceEdit } from "./types";

export function particleTemplateKey(node: ParticleGraphNode): string {
  const signature = node.properties.filter((item) => norm(item.name) === "graph" || isPinProperty(item.name));
  return signature.length
    ? `${node.kind}:${JSON.stringify(signature.map((item) => [item.name, item.value]))}`
    : node.kind;
}
const norm = (value: string): string => value.replaceAll("_", "").toLowerCase();
function isPinProperty(name: string): boolean {
  const root = norm(name.split(".")[0] ?? "");
  return root === "inputpins" || root === "outputpins";
}
function pinNameDirection(name: string): "input" | "output" | undefined {
  const parts = name.split(".").map(norm);
  if (parts.length !== 3 || parts[1] !== "pin" || parts[2] !== "name") return undefined;
  if (parts[0] === "inputpins") return "input";
  if (parts[0] === "outputpins") return "output";
  return undefined;
}
function createsCycle(nodes: readonly NodeSource[], sourceId: number, targetId: number): boolean {
  if (sourceId === targetId) return true;
  const byId = new Map(nodes.map((item) => [item.model.id, item]));
  const visited = new Set<number>([sourceId]);
  const stack = [sourceId];
  while (stack.length) {
    const current = byId.get(stack.pop()!);
    if (!current) continue;
    for (const link of current.model.links) {
      if (link.node === targetId) return true;
      if (!visited.has(link.node)) {
        visited.add(link.node);
        stack.push(link.node);
      }
    }
  }
  return false;
}
const rows = (block: BlockNode | RootNode): AssignmentNode[] =>
  block.statements.filter((item): item is AssignmentNode => item.kind === "assignment");
function field(block: BlockNode | RootNode, name: string): AssignmentNode | undefined {
  const found = rows(block).filter((item) => norm(item.key.text) === norm(name));
  if (found.length > 1) throw new Error(`Duplicate ${name} field. Open the source to repair it.`);
  return found[0];
}
function block(block_: BlockNode | RootNode, name: string): BlockNode | undefined {
  const value = field(block_, name)?.value;
  if (value && value.kind !== "block") throw new Error(`${name} must be a block.`);
  return value as BlockNode | undefined;
}
function scalar(block_: BlockNode | RootNode, name: string): string {
  const value = field(block_, name)?.value;
  if (value?.kind !== "scalar") throw new Error(`Missing or invalid ${name}.`);
  return value.text;
}
function identifier(value: string): number {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))
    throw new Error(`Invalid node ID ${value}.`);
  return Number(value);
}
function parse(text: string): RootNode {
  if (text.length > 8 * 1024 * 1024) throw new Error("Graph exceeds the 8 MiB editor limit.");
  const parsed = parseScript(text);
  if (parsed.errors.length) throw new Error(`Malformed source: ${parsed.errors[0].message}`);
  return parsed.root;
}
interface NodeSource {
  row: AssignmentNode;
  body: BlockNode;
  payload: BlockNode;
  inputs: BlockNode;
  links: Map<string, AssignmentNode>;
  model: ParticleGraphNode;
}
function read(text: string): { nodes: NodeSource[]; container: BlockNode; compound: boolean } {
  const root = parse(text);
  const compound = block(root, "compound_node");
  const graph = block(compound ?? root, "graph");
  const container = graph && block(graph, "nodes");
  if (!container) throw new Error("Source has no graph.nodes block.");
  const nodes: NodeSource[] = [];
  const ids = new Set<number>();
  for (const row of rows(container)) {
    // Unknown metadata is preserved, but graph entries require a node ID.
    if (!row.key.text.startsWith("pdxns:")) continue;
    if (row.value?.kind !== "block") throw new Error(`Invalid node ${row.key.text}.`);
    const body = row.value;
    const id = identifier(scalar(body, "id"));
    if (ids.has(id)) throw new Error(`Duplicate node ID ${id}. Open the source to repair it.`);
    ids.add(id);
    const payload = block(body, "node");
    const inputs = block(body, "inputs");
    if (!payload || !inputs) throw new Error(`Node ${id} needs node and inputs blocks.`);
    const model: ParticleGraphNode = {
      id,
      kind: row.key.text,
      properties: [],
      inputs: [],
      outputs: [],
      links: [],
    };
    const properties = (scope: BlockNode, path: number[], prefix: string): void => {
      rows(scope).forEach((item, index) => {
        if (!item.value) return;
        const name = prefix + item.key.text;
        const next = [...path, index];
        if (item.value.kind === "block" && rows(item.value).length) properties(item.value, next, `${name}.`);
        else
          model.properties.push({
            path: next,
            name,
            value: text.slice(item.value.range.start, item.value.range.end),
          });
      });
    };
    properties(payload, [], "");
    for (const [key, target] of [
      ["input_pins", model.inputs],
      ["output_pins", model.outputs],
    ] as const) {
      const pins = block(payload, key);
      if (pins)
        for (const pin of rows(pins)) {
          if (norm(pin.key.text) === "pin" && pin.value?.kind === "block")
            target.push(scalar(pin.value, "name"));
        }
    }
    const links = new Map<string, AssignmentNode>();
    for (const link of rows(inputs)) {
      if (norm(link.key.text) !== "link") continue;
      if (link.value?.kind !== "block") throw new Error(`Invalid link at node ${id}.`);
      const pin = scalar(link.value, "pin_id");
      if (links.has(pin)) throw new Error(`Duplicate input ${pin} at node ${id}.`);
      links.set(pin, link);
      model.links.push({
        pin,
        node: identifier(scalar(link.value, "linked_node")),
        output: scalar(link.value, "linked_pin"),
      });
      if (!model.inputs.includes(pin)) model.inputs.push(pin);
    }
    nodes.push({ row, body, payload, inputs, links, model });
  }
  for (const node of nodes)
    for (const link of node.model.links) {
      const source = nodes.find((candidate) => candidate.model.id === link.node);
      if (!source) throw new Error(`Node ${node.model.id} links to absent node ${link.node}.`);
      if (!source.model.outputs.includes(link.output)) source.model.outputs.push(link.output);
    }
  return { nodes, container, compound: !!compound };
}

export function readParticleGraph(text: string): ParticleGraph {
  const data = read(text);
  return { compound: data.compound, nodes: data.nodes.map((node) => node.model) };
}
export function applyParticleEdits(text: string, edits: SourceEdit[]): string {
  let result = text;
  let edge = text.length;
  for (const edit of [...edits].sort((a, b) => b.start - a.start || b.end - a.end)) {
    if (edit.end > edge || edit.start < 0 || edit.end < edit.start)
      throw new Error("Overlapping source edits.");
    result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
    edge = edit.start;
  }
  return result;
}
function replacement(item: { range: { start: number; end: number } }, text: string): SourceEdit {
  return { ...item.range, text };
}
function insert(text: string, container: BlockNode, content: string): SourceEdit {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const close = container.closeBrace!;
  return { start: close, end: close, text: `${eol}${content}${eol}` };
}
function quote(text: string): string {
  if (!text || /["\\\r\n\0]/.test(text))
    throw new Error("Pin names cannot be empty or contain quotes, slashes or line breaks.");
  return `"${text}"`;
}
function literal(text: string): void {
  const root = parse(`value=${text}`);
  const item = rows(root);
  const value = item[0]?.value;
  if (root.statements.length !== 1 || item.length !== 1 || !value || value.kind === "tagged-block")
    throw new Error("Enter one literal value, quoted string or literal vector.");
  if (
    value.kind === "block" &&
    value.statements.some((entry) => entry.kind !== "value" || entry.value.kind !== "scalar")
  )
    throw new Error("Only literal vectors can be edited here. Open source for nested blocks.");
  if (`value=${text}`.slice(value.range.end).trim())
    throw new Error("A literal cannot contain trailing comments or statements.");
}

/** A mutation edits only owned spans. Unknown nodes, comments and fields remain in place. */
export function editParticleGraph(
  text: string,
  mutation: ParticleMutation,
  templates: ParticleTemplate[] = []
): SourceEdit[] {
  const graph = read(text);
  const node = "id" in mutation ? graph.nodes.find((item) => item.model.id === mutation.id) : undefined;
  if ("id" in mutation && !node) throw new Error("The selected node no longer exists.");
  const edits: SourceEdit[] = [];
  switch (mutation.type) {
    case "property": {
      if (!mutation.path.length || mutation.path.some((item) => !Number.isSafeInteger(item) || item < 0))
        throw new Error("Invalid property path.");
      let scope = node!.payload;
      let selected: AssignmentNode | undefined;
      for (let i = 0; i < mutation.path.length; i++) {
        selected = rows(scope)[mutation.path[i]];
        if (!selected?.value) throw new Error("The property no longer exists.");
        if (i < mutation.path.length - 1) {
          if (selected.value.kind !== "block") throw new Error("Invalid property path.");
          scope = selected.value;
        }
      }
      const oldValue = selected!.value!;
      if (text.slice(oldValue.range.start, oldValue.range.end) === mutation.value) return [];
      if (oldValue.kind === "block" && rows(oldValue).length)
        throw new Error("Use source editing for structured properties.");
      literal(mutation.value);
      const newValue = rows(parse(`value=${mutation.value}`))[0].value!;
      if (oldValue.kind !== newValue.kind) throw new Error("Keep the property's original value shape.");
      if (oldValue.kind === "scalar" && newValue.kind === "scalar") {
        if (oldValue.quoted && !newValue.quoted) throw new Error("Enter a quoted string.");
        if (!oldValue.quoted && /^(yes|no)$/.test(oldValue.text) && !/^(yes|no)$/.test(newValue.text))
          throw new Error("Enter yes or no.");
        if (
          !oldValue.quoted &&
          Number.isFinite(Number(oldValue.text)) &&
          (newValue.quoted || !Number.isFinite(Number(newValue.text)))
        )
          throw new Error("Enter a finite number.");
      }
      if (oldValue.kind === "block" && newValue.kind === "block") {
        const numeric = (item: BlockNode["statements"][number]): boolean =>
          item.kind === "value" &&
          item.value.kind === "scalar" &&
          !item.value.quoted &&
          Number.isFinite(Number(item.value.text));
        if (
          oldValue.statements.every(numeric) &&
          (oldValue.statements.length !== newValue.statements.length || !newValue.statements.every(numeric))
        )
          throw new Error("Keep the vector's component count and use finite numbers.");
      }
      const property = node!.model.properties.find(
        (item) => JSON.stringify(item.path) === JSON.stringify(mutation.path)
      );
      const direction = property ? pinNameDirection(property.name) : undefined;
      if (
        direction &&
        oldValue.kind === "scalar" &&
        newValue.kind === "scalar" &&
        oldValue.text !== newValue.text
      ) {
        const input = direction === "input";
        if ((input ? node!.model.inputs : node!.model.outputs).includes(newValue.text))
          throw new Error("A pin with that name already exists.");
        quote(newValue.text);
        for (const target of graph.nodes)
          for (const link of target.model.links) {
            const linkRow = target.links.get(link.pin)!;
            if (linkRow.value?.kind !== "block") continue;
            if (input && target === node && link.pin === oldValue.text)
              edits.push(replacement(field(linkRow.value, "pin_id")!.value!, quote(newValue.text)));
            if (!input && link.node === node!.model.id && link.output === oldValue.text)
              edits.push(replacement(field(linkRow.value, "linked_pin")!.value!, quote(newValue.text)));
          }
      }
      if (text.slice(oldValue.range.start, oldValue.range.end) !== mutation.value)
        edits.push(replacement(oldValue, mutation.value));
      break;
    }
    case "link": {
      const source = graph.nodes.find((item) => item.model.id === mutation.node);
      if (!source) throw new Error("The source node no longer exists.");
      const knownInputs = new Set([
        ...node!.model.inputs,
        ...templates.filter((t) => t.key === particleTemplateKey(node!.model)).flatMap((t) => t.inputs),
      ]);
      const knownOutputs = new Set([
        ...source.model.outputs,
        ...templates.filter((t) => t.key === particleTemplateKey(source.model)).flatMap((t) => t.outputs),
      ]);
      if (!knownInputs.has(mutation.pin) || !knownOutputs.has(mutation.output))
        throw new Error("Choose pins observed in this graph or its templates.");
      if (createsCycle(graph.nodes, mutation.node, node!.model.id))
        throw new Error("This connection creates a cycle in the particle graph.");
      const prior = node!.links.get(mutation.pin);
      if (prior?.value?.kind === "block") {
        const sourceField = field(prior.value, "linked_node")!;
        const outputField = field(prior.value, "linked_pin")!;
        edits.push(
          replacement(sourceField.value!, String(mutation.node)),
          replacement(outputField.value!, quote(mutation.output))
        );
      } else {
        // Match the graph's observed structural spelling when available.
        const example = graph.nodes.flatMap((item) => [...item.links.values()])[0];
        const key = (name: string, fallback: string): string =>
          example?.value?.kind === "block" ? (field(example.value, name)?.key.text ?? fallback) : fallback;
        edits.push(
          insert(
            text,
            node!.inputs,
            `\t\t\t${example?.key.text ?? "link"}={ ${key("pin_id", "pin_id")}=${quote(mutation.pin)} ${key("linked_node", "linked_node")}=${mutation.node} ${key("linked_pin", "linked_pin")}=${quote(mutation.output)} }`
          )
        );
      }
      break;
    }
    case "unlink": {
      const link = node!.links.get(mutation.pin);
      if (!link) throw new Error("The connection no longer exists.");
      edits.push(replacement(link, ""));
      break;
    }
    case "delete":
      edits.push(replacement(node!.row, ""));
      for (const target of graph.nodes)
        if (target !== node)
          for (const link of target.model.links)
            if (link.node === mutation.id) edits.push(replacement(target.links.get(link.pin)!, ""));
      break;
    case "duplicate":
    case "add": {
      const template =
        mutation.type === "add" ? templates.find((item) => item.key === mutation.template) : undefined;
      if (mutation.type === "add" && !template) throw new Error("The node template is no longer available.");
      const source = template
        ? read(template.source).nodes.find((item) => item.model.id === template.nodeId)!
        : node!;
      const sourceText = template?.source ?? text;
      const id = Math.max(-1, ...graph.nodes.map((item) => item.model.id)) + 1;
      if (!Number.isSafeInteger(id)) throw new Error("No safe node ID remains.");
      const sourceEdits = [replacement(field(source.body, "id")!.value!, String(id))];
      if (template) for (const link of source.links.values()) sourceEdits.push(replacement(link, ""));
      // Slice after applying relative edits so independent comments survive duplication.
      const copied = applyParticleEdits(
        sourceText.slice(source.row.range.start, source.row.range.end),
        sourceEdits.map((edit) => ({
          ...edit,
          start: edit.start - source.row.range.start,
          end: edit.end - source.row.range.start,
        }))
      );
      edits.push(insert(text, graph.container, `\t\t${copied}`));
      break;
    }
    default:
      throw new Error("Unknown graph edit.");
  }
  read(applyParticleEdits(text, edits));
  return edits;
}

export function particleTemplates(text: string): ParticleTemplate[] {
  const graph = readParticleGraph(text);
  const result = new Map<string, ParticleTemplate>();
  for (const node of graph.nodes) {
    // Compound instances have different interfaces. Keep each referenced graph distinct.
    const reference = node.properties.find((item) => norm(item.name) === "graph")?.value;
    const key = particleTemplateKey(node);
    const prior = result.get(key);
    if (prior) {
      prior.inputs = [...new Set([...prior.inputs, ...node.inputs])];
      prior.outputs = [...new Set([...prior.outputs, ...node.outputs])];
    } else
      result.set(key, {
        key,
        label: reference
          ? `${node.kind} ${reference}`
          : node.properties.some((item) => isPinProperty(item.name))
            ? `${node.kind} (${node.inputs.join(", ")} → ${node.outputs.join(", ")})`
            : node.kind,
        source: text,
        nodeId: node.id,
        inputs: [...node.inputs],
        outputs: [...node.outputs],
      });
  }
  return [...result.values()];
}

export function readParticleLayout(text: string): ParticleLayout {
  const root = parse(text);
  const meta = block(root, "NodeEditorMeta");
  const nodes = meta && block(meta, "Nodes");
  const positions: ParticleLayout["positions"] = {};
  if (nodes)
    for (const node of rows(nodes)) {
      if (!/^\d+$/.test(node.key.text) || node.value?.kind !== "block") continue;
      if (positions[node.key.text]) throw new Error(`Duplicate layout node ${node.key.text}.`);
      const position = block(node.value, "Position");
      if (!position) continue;
      const values = position.statements.map((item) =>
        item.kind === "value" && item.value.kind === "scalar" ? Number(item.value.text) : NaN
      );
      if (values.length !== 2 || !values.every(Number.isFinite))
        throw new Error(`Invalid position for node ${node.key.text}.`);
      positions[node.key.text] = { x: values[0], y: values[1] };
    }
  return { positions };
}
export function editParticleLayout(
  text: string,
  id: number,
  position: ParticlePosition | null
): SourceEdit[] {
  readParticleLayout(text);
  identifier(String(id));
  if (position && (!Number.isFinite(position.x) || !Number.isFinite(position.y)))
    throw new Error("Invalid node position.");
  const root = parse(text);
  const meta = block(root, "NodeEditorMeta");
  const nodes = meta && block(meta, "Nodes");
  const entry = nodes && field(nodes, String(id));
  if (!position) return entry ? [replacement(entry, "")] : [];
  const value = `{ ${position.x} ${position.y} }`;
  if (entry) {
    if (entry.value?.kind !== "block") throw new Error("Invalid layout node.");
    const existing = field(entry.value, "Position");
    return existing?.value
      ? [replacement(existing.value, value)]
      : [insert(text, entry.value, `Position=${value}`)];
  }
  const content = `${id}={ Position=${value} }`;
  if (nodes) return [insert(text, nodes, content)];
  if (meta) return [insert(text, meta, `Nodes={ ${content} }`)];
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  return [
    { start: text.length, end: text.length, text: `${eol}NodeEditorMeta={ Nodes={ ${content} } }${eol}` },
  ];
}
