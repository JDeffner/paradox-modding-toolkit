import type { MeshPreviewWarning, MeshSource } from "@px-lsp/protocol/meshPreview";
import {
  PARTICLE_MODIFIER_KINDS,
  PARTICLE_VALUE_KINDS,
  PARTICLE_PREVIEW_MAX_NODES,
  PARTICLE_PREVIEW_MAX_PARTICLES,
  particleOutputs,
  type ParticleNode,
  type ParticlePreviewEffect,
  type ParticleResourceResolver,
  type ParticleValue,
} from "@px-lsp/protocol/particlePreview";
import {
  LineIndex,
  parseScript,
  type AssignmentNode,
  type BlockNode,
  type RootNode,
  type ValueNode,
} from "../parser";

const MAX_SOURCE_CHARS = 1024 * 1024;
const MAX_EMITTERS = 32;
const structuralKey = (key: string) => key.replaceAll("_", "").toLowerCase();
function assignments(block: BlockNode | RootNode): AssignmentNode[] {
  return block.statements.filter((node): node is AssignmentNode => node.kind === "assignment");
}
function field(block: BlockNode | RootNode, name: string): ValueNode | undefined {
  return (
    assignments(block)
      .filter((node) => structuralKey(node.key.text) === structuralKey(name))
      .at(-1)?.value ?? undefined
  );
}
function blockField(block: BlockNode | RootNode, name: string): BlockNode | undefined {
  const value = field(block, name);
  return value?.kind === "block" ? value : undefined;
}
function scalar(block: BlockNode | RootNode, name: string): string | undefined {
  const value = field(block, name);
  return value?.kind === "scalar" ? value.text : undefined;
}
function number(text: string | undefined, name: string): number {
  if (text === undefined || text.trim() === "" || !Number.isFinite(Number(text)))
    throw new Error(`Invalid particle ${name}.`);
  return Number(text);
}
function integer(text: string | undefined, name: string): number {
  const value = number(text, name);
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`Invalid particle ${name}.`);
  return value;
}
function literal(value: ValueNode | undefined): ParticleValue | undefined {
  if (!value) return undefined;
  if (value.kind === "scalar") {
    if (value.text === "yes" || value.text === "no") return value.text === "yes";
    return number(value.text, "node value");
  }
  if (value.kind !== "block") throw new Error("Unsupported particle node literal.");
  return value.statements.map((node) => {
    if (node.kind !== "value" || node.value.kind !== "scalar")
      throw new Error("Particle vector contains a non-numeric member.");
    return number(node.value.text, "vector member");
  });
}

/** Verified against installed roco_candle, roco_window_sunlight_01 and lowercase candle_glow graphs. */
export function parseParticlePreview(
  text: string,
  sourceUri: string,
  resolveResource: ParticleResourceResolver
): ParticlePreviewEffect {
  if (text.length > MAX_SOURCE_CHARS) throw new Error("Particle source exceeds the 1 MiB preview limit.");
  const parsed = parseScript(text);
  if (parsed.errors.length) throw new Error(`Malformed particle source: ${parsed.errors[0].message}`);
  const graph = blockField(parsed.root, "graph");
  const serialized = graph && blockField(graph, "nodes");
  if (!serialized) throw new Error("Particle source has no graph.nodes block.");
  const maxParticles = integer(scalar(parsed.root, "max_particles"), "max_particles");
  if (maxParticles < 1 || maxParticles > PARTICLE_PREVIEW_MAX_PARTICLES)
    throw new Error(`Particle max_particles must be between 1 and ${PARTICLE_PREVIEW_MAX_PARTICLES}.`);
  const name = decodeURIComponent(
    sourceUri
      .split("/")
      .at(-1)
      ?.replace(/\.particle2$/i, "") ?? "particle"
  );
  const source: MeshSource = { uri: sourceUri, name, line: 0, character: 0 };
  const effect: ParticlePreviewEffect = {
    name,
    source,
    maxParticles,
    nodes: [],
    emitters: [],
    modifiers: [],
    textures: [],
    warnings: [],
  };
  const lines = new LineIndex(text);
  const warn = (node: ParticleNode, message: string, kind: MeshPreviewWarning["kind"] = "unsupported") => {
    effect.warnings.push({ kind, message: `Line ${node.source.line + 1}, node ${node.id}: ${message}` });
  };
  for (const entry of assignments(serialized)) {
    if (effect.nodes.length >= PARTICLE_PREVIEW_MAX_NODES)
      throw new Error(`Particle graph exceeds ${PARTICLE_PREVIEW_MAX_NODES} nodes.`);
    if (entry.value?.kind !== "block" || !entry.key.text.startsWith("pdxns:"))
      throw new Error("Invalid particle graph node.");
    const id = integer(scalar(entry.value, "id"), "node ID");
    if (effect.nodes.some((node) => node.id === id)) throw new Error(`Duplicate particle node ID ${id}.`);
    const payload = blockField(entry.value, "node");
    const inputs = blockField(entry.value, "inputs");
    if (!payload || !inputs) throw new Error(`Particle node ${id} requires node and inputs blocks.`);
    const node: ParticleNode = {
      id,
      kind: entry.key.text.slice("pdxns:".length),
      inputs: Object.create(null) as ParticleNode["inputs"],
      data: {},
      source: { uri: sourceUri, name: `${name}: ${id}`, ...lines.positionAt(entry.key.range.start) },
    };
    const nodeValue = field(payload, "value");
    if (nodeValue && PARTICLE_VALUE_KINDS.has(node.kind)) node.data.value = literal(nodeValue);
    const userData = blockField(payload, "user_data");
    if (userData) node.data.userDataId = scalar(userData, "id");
    node.data.graph = scalar(payload, "graph");
    for (const [fieldName, key] of [
      ["emitter_enabled", "enabled"],
      ["emitter_visually_enabled", "visible"],
    ] as const) {
      const value = scalar(payload, fieldName);
      if (value !== undefined) {
        if (value !== "yes" && value !== "no") throw new Error(`Invalid ${fieldName} at node ${id}.`);
        node.data[key] = value === "yes";
      }
    }
    for (const input of assignments(inputs)) {
      if (structuralKey(input.key.text) !== "link" || input.value?.kind !== "block")
        throw new Error(`Invalid input link at node ${id}.`);
      const pin = scalar(input.value, "pin_id");
      const output = scalar(input.value, "linked_pin");
      if (!pin || !output || node.inputs[pin])
        throw new Error(`Invalid or duplicate input pin at node ${id}.`);
      node.inputs[pin] = { node: integer(scalar(input.value, "linked_node"), "linked node"), output };
    }
    if (node.kind === "gfx:Texture") {
      const reference = scalar(payload, "texture_file");
      if (!reference) throw new Error(`Texture node ${id} has no texture_file.`);
      const resource = resolveResource(reference);
      node.data.textureIndex = effect.textures.length;
      effect.textures.push({ ...resource, slot: `particle:${id}` });
      if (resource.error) warn(node, resource.error, "missing");
    }
    effect.nodes.push(node);
  }
  const nodes = new Map(effect.nodes.map((node) => [node.id, node]));
  const visited = new Set<number>();
  const visiting = new Set<number>();
  const validateLinks = (node: ParticleNode, depth = 0): void => {
    if (depth > 64) throw new Error("Particle graph exceeds the 64-node dependency depth limit.");
    if (visiting.has(node.id)) throw new Error(`Cyclic particle graph at node ${node.id}.`);
    if (visited.has(node.id)) return;
    visiting.add(node.id);
    for (const link of Object.values(node.inputs)) {
      const linked = nodes.get(link.node);
      if (!linked) throw new Error(`Particle node ${node.id} links to absent node ${link.node}.`);
      const outputs = particleOutputs(linked.kind);
      if (outputs.length && !outputs.includes(link.output))
        throw new Error(
          `Particle node ${node.id} links to unsupported output '${link.output}' at node ${linked.id}.`
        );
      validateLinks(linked, depth + 1);
    }
    visiting.delete(node.id);
    visited.add(node.id);
  };
  effect.nodes.forEach((node) => validateLinks(node));
  const unsupportedMemo = new Map<number, ParticleNode | undefined>();
  const unsupportedDependency = (node: ParticleNode): ParticleNode | undefined => {
    if (unsupportedMemo.has(node.id)) return unsupportedMemo.get(node.id);
    for (const link of Object.values(node.inputs)) {
      const linked = nodes.get(link.node)!;
      if (!PARTICLE_VALUE_KINDS.has(linked.kind)) {
        unsupportedMemo.set(node.id, linked);
        return linked;
      }
      const unsupported = unsupportedDependency(linked);
      if (unsupported) {
        unsupportedMemo.set(node.id, unsupported);
        return unsupported;
      }
    }
    unsupportedMemo.set(node.id, undefined);
    return undefined;
  };
  for (const node of effect.nodes) {
    if (node.kind === "particle:Emitter") {
      if (effect.emitters.length >= MAX_EMITTERS)
        throw new Error(`Particle graph exceeds ${MAX_EMITTERS} emitters.`);
      const required = [
        "rate",
        "size",
        "position",
        "direction",
        "speed",
        "color",
        "texture",
        "effect_flags",
        "tag",
      ];
      const missing = required.find((pin) => !node.inputs[pin]);
      const unsupported = unsupportedDependency(node);
      if (missing) {
        warn(node, `Emitter has no '${missing}' input; it cannot be previewed without an engine default.`);
        continue;
      }
      if (unsupported) {
        warn(
          node,
          `Emitter uses unsupported ${unsupported.kind}${unsupported.data.graph ? ` (${unsupported.data.graph})` : ""} at node ${unsupported.id}; no particles are emitted.`
        );
        continue;
      }
      const texture = nodes.get(node.inputs.texture.node);
      const textureIndex = texture?.data.textureIndex;
      if (textureIndex !== undefined && effect.textures[textureIndex].error) {
        warn(node, "Emitter texture is missing; no particles are emitted.", "missing");
        continue;
      }
      effect.emitters.push(node.id);
    } else if (PARTICLE_MODIFIER_KINDS.has(node.kind)) {
      const unsupported = unsupportedDependency(node);
      if (unsupported) {
        warn(
          node,
          `Modifier uses unsupported ${unsupported.kind}${unsupported.data.graph ? ` (${unsupported.data.graph})` : ""} at node ${unsupported.id}; this modifier is omitted.`
        );
        continue;
      }
      effect.modifiers.push(node.id);
    } else if (node.kind.startsWith("particle:") && !PARTICLE_VALUE_KINDS.has(node.kind)) {
      warn(node, `${node.kind} is not supported; this modifier is omitted.`);
    }
  }
  effect.warnings.push({
    kind: "approximation",
    message:
      "Particle preview uses deterministic random samples and 60 Hz emission. Native emitter defaults, lighting, fog and unsupported modifiers are not reproduced.",
  });
  return effect;
}
