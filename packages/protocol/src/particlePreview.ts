import type { MeshPreviewWarning, MeshResource, MeshSource, MeshTexture } from "./meshPreview";

export type ParticleValue = number | boolean | number[];
export interface ParticleLink {
  node: number;
  output: string;
}
export interface ParticleNode {
  id: number;
  kind: string;
  inputs: Record<string, ParticleLink>;
  data: {
    value?: ParticleValue;
    userDataId?: string;
    graph?: string;
    textureIndex?: number;
    enabled?: boolean;
    visible?: boolean;
  };
  source: MeshSource;
}
export interface ParticlePreviewEffect {
  name: string;
  source: MeshSource;
  maxParticles: number;
  nodes: ParticleNode[];
  emitters: number[];
  modifiers: number[];
  textures: MeshTexture[];
  warnings: MeshPreviewWarning[];
}
export interface ParticleInstance {
  id: string;
  emitter: number;
  position: [number, number, number];
  size: [number, number];
  color: [number, number, number, number];
  textureIndex: number;
  billboard: boolean;
  emissive: boolean;
  billboardAxis?: [number, number, number];
  orientation?: [number, number, number, number];
  flipbookTime?: number;
  frame?: number;
  columns?: number;
  rows?: number;
}
export interface ParticleFrame {
  time: number;
  particles: ParticleInstance[];
  warnings: MeshPreviewWarning[];
}
export type ParticleResourceResolver = (reference: string) => MeshResource;

export const PARTICLE_PREVIEW_MAX_NODES = 512;
export const PARTICLE_PREVIEW_MAX_PARTICLES = 1000;
export const PARTICLE_PREVIEW_MAX_TIME = 60;
const MAX_BIRTHS = 12000;
const MAX_OPERATIONS = 1_000_000;

/** Names and pins come from installed gfx/particles/*.particle2 files, including roco_candle. */
export const PARTICLE_VALUE_KINDS = new Set([
  "values:Float",
  "values:Int32",
  "values:Bool",
  "values:Color",
  "values:ConstantVector3",
  "values:ConstVector3f",
  "values:Vector3f",
  "values:Vector2i",
  "gfx:Texture",
  "gfx:RGBA",
  "gfx:RgbaComponents",
  "gfx:HSVA",
  "gfx:HsvaComponents",
  "math:AddF",
  "math:SubF",
  "math:MulF",
  "math:DivF",
  "math:SinF",
  "math:CosF",
  "math:FracF",
  "math:AbsF",
  "math:MinF",
  "math:GreaterThanF",
  "math:GreaterThanEqualF",
  "math:And",
  "math:Or",
  "math:Not",
  "math:randomF",
  "logic:SelectF",
  "particle:GetAge",
  "particle:GetSystemAge",
  "particle:GetUserData",
  "particle:HasTag",
  "particle:EffectFlags",
  "particle:GetPosition",
  "particle:GetDirection",
  "particle:GetVelocity",
]);
export const PARTICLE_MODIFIER_KINDS = new Set([
  "particle:Kill",
  "particle:SetColor",
  "particle:SetSize",
  "particle:SetUniformScale",
  "particle:SetScale",
  "particle:SetFlipbookTime",
]);

/** Serialized output pin names, harvested from the same installed node graphs. */
export function particleOutputs(kind: string): string[] {
  switch (kind) {
    case "gfx:Texture":
      return ["texture"];
    case "gfx:RGBA":
      return ["rgba"];
    case "gfx:HSVA":
      return ["hsva"];
    case "gfx:RgbaComponents":
      return ["red", "green", "blue", "alpha"];
    case "gfx:HsvaComponents":
      return ["hue", "saturation", "value", "alpha"];
    case "math:AddF":
      return ["sum"];
    case "math:SubF":
      return ["difference"];
    case "math:MulF":
      return ["product"];
    case "math:DivF":
      return ["quotient"];
    case "logic:SelectF":
      return ["selected_value"];
    case "particle:GetAge":
    case "particle:GetSystemAge":
      return ["age"];
    case "particle:GetPosition":
      return ["position"];
    case "particle:GetDirection":
      return ["direction"];
    case "particle:GetVelocity":
      return ["velocity"];
    case "particle:EffectFlags":
      return ["effect_flags"];
    default:
      return PARTICLE_VALUE_KINDS.has(kind) ? ["value"] : [];
  }
}

interface Flags {
  billboard: boolean;
  emissive: boolean;
  axis?: number[];
}
type EvalValue = ParticleValue | Flags;
interface Spawn {
  emitter: number;
  index: number;
  birth: number;
  expiry: number;
  tag: number;
  userData: Map<string, EvalValue>;
  initial: ParticleInstance;
  direction: number[];
  speed: number;
}
interface EvalContext {
  time: number;
  age: number;
  emitter: number;
  index: number;
  spawn?: Spawn;
  memo: Map<string, EvalValue>;
  visiting: Set<string>;
}

class ParticleEvaluationError extends Error {}
function number(value: EvalValue): number {
  if (typeof value !== "number" || !Number.isFinite(value))
    throw new ParticleEvaluationError("Expected a finite scalar.");
  return value;
}
function boolean(value: EvalValue): boolean {
  if (typeof value !== "boolean") throw new ParticleEvaluationError("Expected a boolean.");
  return value;
}
function vector(value: EvalValue, length: number): number[] {
  if (!Array.isArray(value) || value.length !== length || value.some((n) => !Number.isFinite(n)))
    throw new ParticleEvaluationError(`Expected a ${length}-component vector.`);
  return value;
}
function random(emitter: number, index: number, node: number): number {
  let seed =
    Math.imul(emitter + 1, 0x9e3779b1) ^ Math.imul(index + 1, 0x85ebca6b) ^ Math.imul(node + 1, 0xc2b2ae35);
  seed ^= seed >>> 16;
  seed = Math.imul(seed, 0x7feb352d);
  seed ^= seed >>> 15;
  return (seed >>> 0) / 0x100000000;
}
function hsva(value: number[]): number[] {
  const [h, s, v, a] = value;
  const hue = (((h % 1) + 1) % 1) * 6;
  const c = v * s;
  const x = c * (1 - Math.abs((hue % 2) - 1));
  const components =
    hue < 1
      ? [c, x, 0]
      : hue < 2
        ? [x, c, 0]
        : hue < 3
          ? [0, c, x]
          : hue < 4
            ? [0, x, c]
            : hue < 5
              ? [x, 0, c]
              : [c, 0, x];
  return [...components.map((n) => n + v - c), a];
}
function rgbaToHsva(value: number[]): number[] {
  const [r, g, b, a] = value;
  const high = Math.max(r, g, b),
    low = Math.min(r, g, b),
    delta = high - low;
  const hue =
    delta === 0
      ? 0
      : high === r
        ? (g - b) / delta / 6
        : high === g
          ? ((b - r) / delta + 2) / 6
          : ((r - g) / delta + 4) / 6;
  return [((hue % 1) + 1) % 1, high === 0 ? 0 : delta / high, high, a];
}

/** Deterministic bounded replay. No renderer, filesystem or accumulated playback state. */
export function sampleParticlePreview(effect: ParticlePreviewEffect, requestedTime: number): ParticleFrame {
  const warnings: MeshPreviewWarning[] = [];
  const warn = (message: string) => {
    if (!warnings.some((warning) => warning.message === message))
      warnings.push({ kind: "unsupported", message });
  };
  if (!Number.isFinite(requestedTime) || requestedTime < 0 || requestedTime > PARTICLE_PREVIEW_MAX_TIME) {
    warn(`Particle playback supports times from 0 to ${PARTICLE_PREVIEW_MAX_TIME} seconds.`);
    return { time: requestedTime, particles: [], warnings };
  }
  if (
    effect.nodes.length > PARTICLE_PREVIEW_MAX_NODES ||
    effect.maxParticles < 1 ||
    effect.maxParticles > PARTICLE_PREVIEW_MAX_PARTICLES
  ) {
    warn("Particle graph exceeds the preview bounds.");
    return { time: requestedTime, particles: [], warnings };
  }
  const nodes = new Map(effect.nodes.map((node) => [node.id, node]));
  let operations = 0;
  const context = (time: number, emitter: number, index: number, spawn?: Spawn): EvalContext => ({
    time,
    age: spawn ? time - spawn.birth : 0,
    emitter,
    index,
    spawn,
    memo: new Map(),
    visiting: new Set(),
  });
  const evaluate = (link: ParticleLink, ctx: EvalContext): EvalValue => {
    if (++operations > MAX_OPERATIONS)
      throw new ParticleEvaluationError("Particle evaluation reached its operation limit.");
    const key = `${link.node}:${link.output}`;
    const cached = ctx.memo.get(key);
    if (cached !== undefined) return cached;
    if (ctx.visiting.has(key)) throw new ParticleEvaluationError("Cyclic particle graph.");
    const node = nodes.get(link.node);
    if (!node) throw new ParticleEvaluationError(`Missing node ${link.node}.`);
    const outputs = particleOutputs(node.kind);
    if (outputs.length && !outputs.includes(link.output))
      throw new ParticleEvaluationError(`Node ${node.id} (${node.kind}) has no '${link.output}' output.`);
    ctx.visiting.add(key);
    const input = (pin: string): EvalValue => {
      const connected = node.inputs[pin];
      if (!connected)
        throw new ParticleEvaluationError(`Node ${node.id} (${node.kind}) has no '${pin}' input.`);
      return evaluate(connected, ctx);
    };
    const scalar = (pin: string) => number(input(pin));
    let result: EvalValue;
    switch (node.kind) {
      case "values:Float":
      case "values:Int32":
      case "values:Bool":
      case "values:Color":
      case "values:ConstantVector3":
      case "values:ConstVector3f":
        if (node.data.value === undefined) throw new ParticleEvaluationError(`Node ${node.id} has no value.`);
        result = node.data.value;
        break;
      case "values:Vector3f":
        result = [scalar("x"), scalar("y"), scalar("z")];
        break;
      case "values:Vector2i":
        result = [scalar("x"), scalar("y")];
        break;
      case "gfx:Texture":
        if (node.data.textureIndex === undefined)
          throw new ParticleEvaluationError(`Texture node ${node.id} has no resolved reference.`);
        result = node.data.textureIndex;
        break;
      case "math:AddF":
        result = scalar("term1") + scalar("term2");
        break;
      case "math:SubF":
        result = scalar("term1") - scalar("term2");
        break;
      case "math:MulF":
        result = scalar("factor1") * scalar("factor2");
        break;
      case "math:DivF":
        result = scalar("dividend") / scalar("divisor");
        break;
      case "math:SinF":
        result = Math.sin(scalar("operand"));
        break;
      case "math:CosF":
        result = Math.cos(scalar("operand"));
        break;
      case "math:FracF": {
        const n = scalar("operand");
        result = n - Math.floor(n);
        break;
      }
      case "math:AbsF":
        result = Math.abs(scalar("operand"));
        break;
      case "math:MinF":
        result = Math.min(scalar("op1"), scalar("op2"));
        break;
      case "math:GreaterThanF":
        result = scalar("op1") > scalar("op2");
        break;
      case "math:GreaterThanEqualF":
        result = scalar("op1") >= scalar("op2");
        break;
      case "math:And":
        result = boolean(input("op1")) && boolean(input("op2"));
        break;
      case "math:Or":
        result = boolean(input("op1")) || boolean(input("op2"));
        break;
      case "math:Not":
        result = !boolean(input("operand"));
        break;
      case "logic:SelectF":
        result = input(boolean(input("select")) ? "true_value" : "false_value");
        break;
      case "math:randomF": {
        const lo = scalar("limit1"),
          hi = scalar("limit2");
        result = lo + random(ctx.emitter, ctx.index, node.id) * (hi - lo);
        break;
      }
      case "particle:GetAge":
        result = ctx.age;
        break;
      case "particle:GetSystemAge":
        result = ctx.time;
        break;
      case "particle:GetUserData": {
        const value = node.data.userDataId ? ctx.spawn?.userData.get(node.data.userDataId) : undefined;
        if (value === undefined)
          throw new ParticleEvaluationError(`No particle user data '${node.data.userDataId ?? ""}'.`);
        result = value;
        break;
      }
      case "particle:HasTag":
        result = ctx.spawn?.tag === scalar("tag");
        break;
      case "particle:GetPosition": {
        if (!ctx.spawn)
          throw new ParticleEvaluationError("Particle position is unavailable during emission.");
        result = ctx.spawn.initial.position.map(
          (n, i) => n + ctx.spawn!.direction[i] * ctx.spawn!.speed * ctx.age
        );
        break;
      }
      case "particle:GetDirection":
      case "particle:GetVelocity": {
        if (!ctx.spawn)
          throw new ParticleEvaluationError("Particle properties are unavailable during emission.");
        result =
          node.kind === "particle:GetDirection"
            ? ctx.spawn.direction
            : ctx.spawn.direction.map((n) => n * ctx.spawn!.speed);
        break;
      }
      case "gfx:RGBA":
        result = [scalar("red"), scalar("green"), scalar("blue"), scalar("α")];
        break;
      case "gfx:RgbaComponents": {
        const components = vector(input("rgba"), 4);
        const channel = ["red", "green", "blue", "alpha"].indexOf(link.output);
        if (channel < 0) throw new ParticleEvaluationError(`Unsupported RGBA output '${link.output}'.`);
        result = components[channel];
        break;
      }
      case "gfx:HSVA":
        result = hsva([scalar("hue"), scalar("saturation"), scalar("value"), scalar("α")]);
        break;
      case "gfx:HsvaComponents": {
        const components = rgbaToHsva(vector(input("hsva"), 4));
        const channel = ["hue", "saturation", "value", "alpha"].indexOf(link.output);
        if (channel < 0) throw new ParticleEvaluationError(`Unsupported HSVA output '${link.output}'.`);
        result = components[channel];
        break;
      }
      case "particle:EffectFlags":
        result = {
          billboard: boolean(input("billboard")),
          emissive: boolean(input("emissive")),
          ...(node.inputs.billboard_axis ? { axis: vector(input("billboard_axis"), 3) } : {}),
        };
        break;
      default:
        throw new ParticleEvaluationError(
          `Unsupported node ${node.id} (${node.kind}${node.data.graph ? `: ${node.data.graph}` : ""}).`
        );
    }
    if (typeof result === "number" && !Number.isFinite(result))
      throw new ParticleEvaluationError(`Node ${node.id} returned a non-finite value.`);
    ctx.visiting.delete(key);
    ctx.memo.set(key, result);
    return result;
  };
  const linked = (node: ParticleNode, pin: string, ctx: EvalContext): EvalValue => {
    if (!node.inputs[pin]) throw new ParticleEvaluationError(`Emitter ${node.id} has no '${pin}' input.`);
    return evaluate(node.inputs[pin], ctx);
  };
  const killDeadline = (link: ParticleLink, ctx: EvalContext): number => {
    const node = nodes.get(link.node)!;
    if (
      (node.kind === "math:GreaterThanF" || node.kind === "math:GreaterThanEqualF") &&
      nodes.get(node.inputs.op1?.node)?.kind === "particle:GetAge"
    )
      return Math.max(0, number(evaluate(node.inputs.op2, ctx)));
    if (node.kind === "math:And")
      return Math.max(killDeadline(node.inputs.op1, ctx), killDeadline(node.inputs.op2, ctx));
    if (node.kind === "math:Or")
      return Math.min(killDeadline(node.inputs.op1, ctx), killDeadline(node.inputs.op2, ctx));
    if (node.kind === "values:Bool" || node.kind === "particle:HasTag")
      return boolean(evaluate(link, ctx)) ? 0 : Infinity;
    throw new ParticleEvaluationError(`Kill condition at node ${node.id} is not a supported age threshold.`);
  };
  const expired = (spawn: Spawn, time: number): boolean => {
    if (spawn.expiry !== time) return spawn.expiry < time;
    const ctx = context(time, spawn.emitter, spawn.index, spawn);
    return effect.modifiers.some((id) => {
      const modifier = nodes.get(id)!;
      return modifier.kind === "particle:Kill" && boolean(linked(modifier, "condition", ctx));
    });
  };
  interface Birth {
    emitter: ParticleNode;
    index: number;
    time: number;
  }
  const births: Birth[] = [];
  const failedEmitters = new Set<number>();
  const rejectEmitter = (emitterId: number, error: unknown) => {
    failedEmitters.add(emitterId);
    warn(`Emitter ${emitterId}: ${error instanceof Error ? error.message : String(error)}`);
  };
  // Emission schedules do not depend on occupancy. Stable IDs also resolve simultaneous births.
  for (const emitterId of [...new Set(effect.emitters)].sort((a, b) => a - b)) {
    const emitter = nodes.get(emitterId);
    if (!emitter || emitter.data.enabled === false || emitter.data.visible === false) continue;
    try {
      const scheduled: Birth[] = [];
      let phase = 0;
      let index = 0;
      const steps = Math.ceil(requestedTime * 60);
      for (let step = 0; step < steps; step++) {
        const start = step / 60;
        const end = Math.min(requestedTime, (step + 1) / 60);
        const rate = number(linked(emitter, "rate", context(start, emitterId, 0)));
        if (rate < 0) throw new ParticleEvaluationError("Emission rate is negative.");
        const previousPhase = phase;
        phase += rate * (end - start);
        const emitted = Math.floor(phase + 1e-9);
        phase -= emitted;
        if (births.length + scheduled.length + emitted > MAX_BIRTHS)
          throw new ParticleEvaluationError("Particle emission reached its preview limit.");
        for (let n = 0; n < emitted; n++)
          scheduled.push({ emitter, index: index++, time: start + (n + 1 - previousPhase) / rate });
      }
      births.push(...scheduled);
    } catch (error) {
      rejectEmitter(emitterId, error);
    }
  }
  births.sort((a, b) => a.time - b.time || a.emitter.id - b.emitter.id || a.index - b.index);
  const createSpawn = (emitter: ParticleNode, index: number, birth: number): Spawn => {
    const emitterId = emitter.id;
    const ctx = context(birth, emitterId, index);
    const flags = linked(emitter, "effect_flags", ctx);
    if (typeof flags !== "object" || Array.isArray(flags))
      throw new ParticleEvaluationError("Invalid particle effect flags.");
    const rawColor = vector(linked(emitter, "color", ctx), 4);
    const size = number(linked(emitter, "size", ctx));
    if (size < 0) throw new ParticleEvaluationError("Particle size is negative.");
    const textureIndex = number(linked(emitter, "texture", ctx));
    if (!Number.isInteger(textureIndex) || !effect.textures[textureIndex])
      throw new ParticleEvaluationError("Invalid particle texture reference.");
    if (effect.textures[textureIndex].error)
      throw new ParticleEvaluationError(
        `Texture cannot be previewed: ${effect.textures[textureIndex].error}`
      );
    if (emitter.inputs.orientation)
      throw new ParticleEvaluationError("Explicit emitter orientation is not supported.");
    const initial: ParticleInstance = {
      id: `${emitterId}:${index}`,
      emitter: emitterId,
      position: vector(linked(emitter, "position", ctx), 3) as [number, number, number],
      size: [size, size],
      color: rawColor as [number, number, number, number],
      textureIndex,
      billboard: flags.billboard,
      emissive: flags.emissive,
      ...(flags.axis ? { billboardAxis: flags.axis as [number, number, number] } : {}),
    };
    const direction = vector(linked(emitter, "direction", ctx), 3);
    if (
      emitter.inputs.angular_velocity &&
      vector(evaluate(emitter.inputs.angular_velocity, ctx), 3).some((n) => n !== 0)
    )
      throw new ParticleEvaluationError("Nonzero angular velocity is not supported.");
    const spawn: Spawn = {
      emitter: emitterId,
      index,
      birth,
      expiry: Infinity,
      tag: number(linked(emitter, "tag", ctx)),
      userData: new Map(),
      initial,
      direction,
      speed: number(linked(emitter, "speed", ctx)),
    };
    for (const [pin, link] of Object.entries(emitter.inputs))
      if (pin.startsWith("usr:")) spawn.userData.set(pin, evaluate(link, ctx));
    const dims =
      emitter.inputs.flipbook_dimensions && vector(evaluate(emitter.inputs.flipbook_dimensions, ctx), 2);
    if (dims) {
      if (dims.some((n) => !Number.isInteger(n) || n < 1 || n > 128))
        throw new ParticleEvaluationError("Invalid flipbook dimensions.");
      [initial.columns, initial.rows] = dims;
    }
    const spawnCtx = context(birth, emitterId, index, spawn);
    for (const modifierId of effect.modifiers) {
      const modifier = nodes.get(modifierId)!;
      if (modifier.kind === "particle:Kill")
        spawn.expiry = Math.min(spawn.expiry, birth + killDeadline(modifier.inputs.condition, spawnCtx));
    }
    return spawn;
  };
  const sampleSpawn = (spawn: Spawn): ParticleInstance => {
    const instance: ParticleInstance = {
      ...spawn.initial,
      position: spawn.initial.position.map(
        (n, i) => n + spawn.direction[i] * spawn.speed * (requestedTime - spawn.birth)
      ) as [number, number, number],
      size: [...spawn.initial.size],
      color: [...spawn.initial.color],
    };
    const ctx = context(requestedTime, spawn.emitter, spawn.index, spawn);
    for (const modifierId of effect.modifiers) {
      const modifier = nodes.get(modifierId)!;
      if (modifier.kind === "particle:Kill") continue;
      if (!boolean(linked(modifier, "condition", ctx))) continue;
      switch (modifier.kind) {
        case "particle:SetColor": {
          const color = vector(linked(modifier, "color", ctx), 4);
          instance.color = color as [number, number, number, number];
          break;
        }
        case "particle:SetSize": {
          const size = number(linked(modifier, "size", ctx));
          instance.size = [size, size];
          break;
        }
        case "particle:SetUniformScale": {
          const scale = number(linked(modifier, "size", ctx));
          instance.size = spawn.initial.size.map((n) => n * scale) as [number, number];
          break;
        }
        case "particle:SetScale": {
          const scale = vector(linked(modifier, "size", ctx), 3);
          instance.size = [spawn.initial.size[0] * scale[0], spawn.initial.size[1] * scale[1]];
          break;
        }
        case "particle:SetFlipbookTime": {
          if (!instance.columns || !instance.rows)
            throw new ParticleEvaluationError("Flipbook time has no declared dimensions.");
          instance.flipbookTime = number(linked(modifier, "time", ctx));
          const cells = instance.columns * instance.rows;
          instance.frame = ((Math.trunc(cells * instance.flipbookTime) % cells) + cells) % cells;
          break;
        }
      }
    }
    if (
      [...instance.position, ...instance.size, ...instance.color].some((n) => !Number.isFinite(n)) ||
      instance.size.some((n) => n < 0)
    )
      throw new ParticleEvaluationError("Particle geometry or color is outside the numeric preview bounds.");
    return instance;
  };
  // If an emitter fails, replay without it so it cannot consume another emitter's capacity.
  // Each retry excludes one emitter, and graph evaluation keeps its global operation bound.
  for (;;) {
    const active: Spawn[] = [];
    const particles: ParticleInstance[] = [];
    let evaluatingEmitter = 0;
    try {
      for (const birth of births) {
        if (failedEmitters.has(birth.emitter.id)) continue;
        for (let i = active.length - 1; i >= 0; i--) {
          evaluatingEmitter = active[i].emitter;
          if (expired(active[i], birth.time)) active.splice(i, 1);
        }
        if (active.length >= effect.maxParticles) continue;
        evaluatingEmitter = birth.emitter.id;
        active.push(createSpawn(birth.emitter, birth.index, birth.time));
      }
      for (const spawn of active) {
        evaluatingEmitter = spawn.emitter;
        if (!expired(spawn, requestedTime)) particles.push(sampleSpawn(spawn));
      }
      return { time: requestedTime, particles, warnings };
    } catch (error) {
      rejectEmitter(evaluatingEmitter, error);
    }
  }
}
