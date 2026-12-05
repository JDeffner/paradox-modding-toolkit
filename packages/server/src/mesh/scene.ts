/** Read-only scenes resolved from the binary mesh, current asset text and the existing index. */
import * as fs from "fs";
import * as path from "path";
import { URI } from "vscode-uri";
import type { ParadoxSettings } from "@px-lsp/protocol/protocol";
import { normalizeIndexingPolicy } from "@px-lsp/protocol/indexingPolicy";
import type {
  MeshPreviewParams,
  MeshPreviewResult,
  MeshPreviewScene,
  MeshPreviewWarning,
  MeshResource,
  MeshSource,
  MeshTexture,
  MeshUsagesResult,
  MeshAnimation,
} from "@px-lsp/protocol/meshPreview";
import { matchAnimationBone } from "@px-lsp/protocol/meshPreview";
import { activeProfile } from "../games/active";
import { assetRoots, resolveAssetPath } from "../features/assetPaths";
import type { DefinitionIndex } from "../index/indexer";
import type { ReferenceIndex } from "../index/references";
import {
  LineIndex,
  parseScript,
  walkStatements,
  type AssignmentNode,
  type BlockNode,
  type RootNode,
} from "../parser";
import { decodeMesh } from "./index";
import { decodeAnimation } from "./animation";
import { parseParticlePreview } from "./particles";

export interface MeshSceneDependencies {
  settings: ParadoxSettings;
  index: DefinitionIndex;
  refIndex: ReferenceIndex;
  /** Absolute filename, with unsaved editor text taking priority over disk. */
  readText?: (file: string, maxBytes?: number) => Promise<string>;
  openAssets?: () => Iterable<{ uri: string; text: string }>;
}

const MAX_BYTES = 128 * 1024 * 1024;
const MAX_ASSET_CHARS = 8 * 1024 * 1024;
const MAX_PARTICLE_BYTES = 1024 * 1024;
const MAX_OPEN_ASSETS = 256;
const MAX_USAGE_FILES = 4000;
const MAX_USAGES = 200;
const MAX_GEOMETRY_VALUES = 12_000_000;

export async function readBoundedText(file: string, limit: number, label: string): Promise<string> {
  const handle = await fs.promises.open(file, "r");
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error(`${label} is not a file.`);
    if (info.size > limit) throw new Error(`${label} exceeds the preview size limit.`);
    const buffer = Buffer.alloc(limit + 1);
    let length = 0;
    while (length < buffer.length) {
      const read = await handle.read(buffer, length, buffer.length - length, null);
      if (!read.bytesRead) break;
      length += read.bytesRead;
    }
    if (length > limit) throw new Error(`${label} exceeds the preview size limit.`);
    return buffer.toString("utf8", 0, length);
  } finally {
    await handle.close();
  }
}

function assetIndexingEnabled(settings: ParadoxSettings): boolean {
  return normalizeIndexingPolicy(settings).groups.assets;
}

function assetIndexingLimitation(settings: ParadoxSettings): string | undefined {
  const policy = normalizeIndexingPolicy(settings);
  if (!policy.groups.assets)
    return "Asset indexing is disabled; results may omit definitions in other files.";
  if (policy.exclude.length > 0)
    return "Background indexing excludes some paths; results may omit definitions in excluded unopened files.";
  return undefined;
}

interface AssetDefinition {
  name: string;
  kind: string;
  node: AssignmentNode;
  block: BlockNode;
  uri: string;
  lines: LineIndex;
}

function assignments(block: BlockNode, key?: string): AssignmentNode[] {
  return block.statements.filter(
    (s): s is AssignmentNode => s.kind === "assignment" && (key === undefined || s.key.text === key)
  );
}

function scalar(block: BlockNode, key: string): string | undefined {
  const value = assignments(block, key).at(-1)?.value;
  return value?.kind === "scalar" ? value.text : undefined;
}

function numeric(block: BlockNode, key: string, fallback: number): number {
  const text = scalar(block, key);
  if (text === undefined) return fallback;
  const value = Number(text);
  if (!Number.isFinite(value)) throw new Error(`Invalid ${key}: '${text}'.`);
  return value;
}

function source(def: AssetDefinition, node: AssignmentNode = def.node): MeshSource {
  return { uri: def.uri, name: def.name, ...def.lines.positionAt(node.key.range.start) };
}

/** Same-file scalar variables occur in the installed debug/shader_test.asset material fields. */
function expandLocalVariables(root: RootNode): void {
  const variables = new Map<string, { text: string; quoted: boolean }>();
  for (const node of root.statements) {
    if (node.kind === "assignment" && node.key.text.startsWith("@") && node.value?.kind === "scalar")
      variables.set(node.key.text, node.value);
  }
  const resolve = (name: string): string => {
    const visited = new Set<string>();
    let current = name;
    while (current.startsWith("@")) {
      if (visited.has(current)) throw new Error(`Cyclic asset variable '${current}'.`);
      if (visited.size >= 128) throw new Error("Asset variable chain exceeds the supported limit.");
      visited.add(current);
      const variable = variables.get(current);
      if (!variable)
        throw new Error(
          `Unresolved asset variable '${current}'. Only same-file scalar variables are supported.`
        );
      if (variable.quoted || !variable.text.startsWith("@")) return variable.text;
      current = variable.text;
    }
    return current;
  };
  walkStatements(root, (node) => {
    if (node.kind !== "assignment" || node.key.text.startsWith("@")) return;
    if (node.value?.kind === "scalar" && !node.value.quoted && node.value.text.startsWith("@"))
      node.value.text = resolve(node.value.text);
  });
}

function parseAssets(uri: string, text: string): AssetDefinition[] {
  if (text.length > MAX_ASSET_CHARS) throw new Error("Asset source exceeds the 8 MiB preview limit.");
  const result = parseScript(text);
  if (result.errors.length) throw new Error(`Malformed asset source: ${result.errors[0].message}`);
  expandLocalVariables(result.root);
  const lines = new LineIndex(text);
  const defs: AssetDefinition[] = [];
  for (const node of result.root.statements) {
    if (node.kind !== "assignment" || node.value?.kind !== "block") continue;
    const name = scalar(node.value, "name");
    if (name) defs.push({ name, kind: node.key.text, node, block: node.value, uri, lines });
  }
  return defs;
}

function key(file: string): string {
  const normalized = path.resolve(file);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function inside(root: string, file: string): boolean {
  const rel = path.relative(root, file);
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/** Select the document's owning workspace mod, matching other asset readers. */
function ownerSettings(settings: ParadoxSettings, file: string): ParadoxSettings {
  const roots = [settings.modPath, ...(settings.workspaceMods ?? [])].filter((r): r is string => !!r);
  const owner = roots.filter((root) => inside(root, file)).sort((a, b) => b.length - a.length)[0];
  return owner ? { ...settings, modPath: owner, workspaceMods: roots.filter((r) => r !== owner) } : settings;
}

function vanillaSettings(settings: ParadoxSettings): ParadoxSettings {
  return { ...settings, modPath: null, parentPaths: [], workspaceMods: [] };
}

function baselineFile(file: string, settings: ParadoxSettings): string {
  if (!settings.gamePath) throw new Error("Configure the game data folder to compare with vanilla.");
  const roots = assetRoots(settings);
  const owner = roots.find(({ root }) => inside(root, file));
  if (!owner)
    throw new Error(
      "The source is outside the configured content roots; no vanilla counterpart can be identified."
    );
  if (owner.label === "vanilla" || owner.label === "engine") return file;
  const rel = path.relative(owner.root, file).split(path.sep).join("/");
  const resolved = resolveAssetPath(vanillaSettings(settings), URI.file(file).toString(), rel);
  if (!resolved) throw new Error(`No vanilla counterpart exists for '${rel}'.`);
  return resolved.fsPath;
}

class Context {
  readonly dependencies = new Set<string>();
  readonly settings: ParadoxSettings;
  private readonly files = new Map<string, Promise<AssetDefinition[]>>();
  private readonly open = new Map<string, AssetDefinition[]>();
  private readonly openText = new Map<string, string>();

  constructor(
    readonly deps: MeshSceneDependencies,
    file: string,
    readonly vanilla: boolean
  ) {
    this.settings = vanilla ? vanillaSettings(deps.settings) : ownerSettings(deps.settings, file);
    if (!vanilla) {
      let count = 0;
      for (const doc of deps.openAssets?.() ?? []) {
        if (++count > MAX_OPEN_ASSETS)
          throw new Error("Too many open asset files; close some assets before previewing.");
        // An unrelated incomplete editor document must not block a valid scene.
        this.open.set(key(URI.parse(doc.uri).fsPath), parseAssetsTolerant(doc.uri, doc.text));
        this.openText.set(key(URI.parse(doc.uri).fsPath), doc.text);
      }
    }
  }

  async load(uri: string, track = true): Promise<AssetDefinition[]> {
    if (track) this.dependencies.add(uri);
    const file = URI.parse(uri).fsPath;
    let promise = this.files.get(key(file));
    if (!promise) {
      promise = (async () => {
        const text =
          this.openText.get(key(file)) ??
          (!this.vanilla && this.deps.readText
            ? await this.deps.readText(file, MAX_ASSET_CHARS)
            : await readBoundedText(file, MAX_ASSET_CHARS, "Asset file"));
        return parseAssets(uri, text);
      })();
      this.files.set(key(file), promise);
    }
    return promise;
  }

  effectiveUri(file: string): string {
    const owner = assetRoots(this.settings).find(({ root }) => inside(root, file));
    if (!owner) return URI.file(file).toString();
    const relative = path.relative(owner.root, file).split(path.sep).join("/");
    return URI.file(
      resolveAssetPath(this.settings, URI.file(file).toString(), relative)?.fsPath ?? file
    ).toString();
  }

  async find(
    name: string,
    kind: AssetDefinition["kind"],
    local: AssetDefinition[],
    track = true
  ): Promise<AssetDefinition | undefined> {
    const roots = assetRoots(this.settings);
    const rank = (file: string) => roots.findIndex(({ root }) => inside(root, file));
    const candidates = new Map<string, string>();
    for (const def of local) {
      if (def.name !== name || def.kind !== kind) continue;
      const effective = this.effectiveUri(URI.parse(def.uri).fsPath);
      candidates.set(key(URI.parse(effective).fsPath), effective);
    }
    if (assetIndexingEnabled(this.settings)) {
      for (const def of this.deps.index.lookupAll(name)) {
        if (def.kind !== "asset" || def.container !== kind || rank(def.file) < 0) continue;
        if (this.vanilla && def.source !== "vanilla") continue;
        const effective = this.effectiveUri(def.file);
        candidates.set(key(URI.parse(effective).fsPath), effective);
      }
    }
    for (const [file, defs] of this.open) {
      if (rank(file) >= 0 && defs.some((d) => d.kind === kind && d.name === name))
        candidates.set(file, defs[0].uri);
    }
    const ordered = [...candidates.values()].sort((a, b) => {
      const af = URI.parse(a).fsPath;
      const bf = URI.parse(b).fsPath;
      const ar = rank(af);
      const br = rank(bf);
      const priority = (ar < 0 ? roots.length : ar) - (br < 0 ? roots.length : br);
      const ak = key(af);
      const bk = key(bf);
      // Match the lexical directory-entry ordering used by fsWalk, with the later file winning.
      return priority || (ak < bk ? 1 : ak > bk ? -1 : 0);
    });
    for (const uri of ordered) {
      const defs = await this.load(uri, track);
      const match = defs.filter((d) => d.name === name && d.kind === kind).at(-1);
      if (match) return match;
    }
    return undefined;
  }

  async candidateAssets(
    file: string,
    includeIndex: boolean
  ): Promise<{ files: string[]; limitation?: string }> {
    const files = new Map<string, string>();
    const roots = assetRoots(this.settings);
    const owner = roots.find(({ root }) => inside(root, file));
    const dirs = owner
      ? roots.map(({ root }) => path.join(root, path.relative(owner.root, path.dirname(file))))
      : [path.dirname(file)];
    for (const [openFile, defs] of this.open) {
      if (includeIndex || dirs.some((dir) => key(dir) === key(path.dirname(openFile))))
        if (defs.length) files.set(openFile, defs[0].uri);
    }
    let omitted = false;
    for (const dir of dirs) {
      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(dir, { withFileTypes: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".asset")) continue;
        if (files.size >= MAX_OPEN_ASSETS) {
          omitted = true;
          break;
        }
        const uri = this.effectiveUri(path.join(dir, entry.name));
        files.set(key(URI.parse(uri).fsPath), uri);
      }
    }
    if (includeIndex && assetIndexingEnabled(this.settings)) {
      for (const def of this.deps.index.all()) {
        if (def.kind !== "asset" || (this.vanilla && def.source !== "vanilla")) continue;
        const uri = this.effectiveUri(def.file);
        files.set(key(URI.parse(uri).fsPath), uri);
        if (files.size > MAX_USAGE_FILES) {
          omitted = true;
          break;
        }
      }
    }
    return {
      files: [...files.values()].slice(0, MAX_USAGE_FILES),
      limitation: omitted ? "Resource lookup is bounded; some asset files were not checked." : undefined,
    };
  }

  resource(uri: string, reference: string): MeshResource {
    const resolved = resolveAssetPath(this.settings, uri, reference);
    // Watch candidates too, so creating an override or missing resource refreshes the view.
    if (!path.isAbsolute(reference) && !reference.replace(/\\/g, "/").split("/").includes("..")) {
      const docFile = URI.parse(uri).fsPath;
      const roots = assetRoots(this.settings);
      const owner = roots.find(({ root }) => inside(root, docFile));
      for (const { root } of roots) {
        const rooted = /^(gfx|gui|fonts|sound|music|dlc)[/\\]/i.test(reference);
        const folder = rooted
          ? root
          : owner
            ? path.join(root, path.relative(owner.root, path.dirname(docFile)))
            : path.dirname(docFile);
        this.dependencies.add(URI.file(path.join(folder, reference)).toString());
      }
    }
    if (resolved) {
      this.dependencies.add(URI.file(resolved.fsPath).toString());
      return { reference, fsPath: resolved.fsPath, origin: resolved.label };
    }
    return { reference, error: `Missing resource: ${reference}` };
  }
}

/** Used only to discover names in unrelated dirty files; selected sources are parsed strictly. */
function parseAssetsTolerant(uri: string, text: string): AssetDefinition[] {
  if (text.length > MAX_ASSET_CHARS) return [];
  const lines = new LineIndex(text);
  const root = parseScript(text).root;
  try {
    expandLocalVariables(root);
  } catch {
    // Name discovery does not validate unrelated documents. load() reports this if selected.
  }
  return root.statements.flatMap((node) => {
    if (node.kind !== "assignment" || node.value?.kind !== "block" || !scalar(node.value, "name")) return [];
    const name = scalar(node.value, "name");
    return name
      ? [{ name, kind: node.key.text, node, block: node.value, uri, lines } as AssetDefinition]
      : [];
  });
}

function textureOverrides(block: BlockNode): Record<string, string> {
  const textures: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const node of assignments(block)) {
    if (node.key.text.startsWith("texture_") && node.value?.kind === "scalar")
      textures[node.key.text.slice("texture_".length)] = node.value.text;
    if (node.key.text === "texture" && node.value?.kind === "block") {
      const file = scalar(node.value, "file");
      const index = scalar(node.value, "index");
      if (file && index !== undefined) textures[`index:${index}`] = file;
    }
  }
  return textures;
}

function vector(block: BlockNode, name: string): number[] | undefined {
  const value = assignments(block, name).at(-1)?.value;
  if (value?.kind !== "block") return undefined;
  const values = value.statements.map((s) =>
    s.kind === "value" && s.value.kind === "scalar" ? Number(s.value.text) : NaN
  );
  return values.length && values.every(Number.isFinite) ? values : undefined;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function animationDeclarations(ctx: Context, def: AssetDefinition, track = true) {
  const declarations: { def: AssetDefinition; node: AssignmentNode; kind: MeshAnimation["kind"] }[] = [];
  const warnings: string[] = [];
  const imports = activeProfile().schema.find((entry) => entry.kind === "asset")?.assetFields?.[
    "entity/state/animation"
  ]?.target?.imports;
  const visiting = new Set<string>();
  let visited = 0;
  const collect = async (owner: AssetDefinition, depth: number): Promise<void> => {
    const identity = `${owner.uri}:${owner.kind}:${owner.name}`;
    if (visiting.has(identity)) {
      warnings.push(`Cyclic animation import '${owner.name}'.`);
      return;
    }
    if (depth > 16 || ++visited > 32) {
      warnings.push("Animation imports exceed the 32-set or 16-level preview limit.");
      return;
    }
    visiting.add(identity);
    if (imports) {
      for (const node of assignments(owner.block, imports.block)) {
        if (node.value?.kind !== "block" || scalar(node.value, imports.typeKey) !== imports.type) continue;
        const name = scalar(node.value, imports.nameKey);
        if (!name) {
          warnings.push(`Animation import in '${owner.name}' has no name.`);
          continue;
        }
        try {
          const local = await ctx.load(owner.uri, track);
          const imported = await ctx.find(name, imports.type, local, track);
          if (imported) await collect(imported, depth + 1);
          else
            warnings.push(
              `Cannot resolve animation set '${name}'.${ctx.settings.indexAssets === false ? " Enable px.indexAssets to resolve sets in other files." : " Check the asset index and configured content roots."}`
            );
        } catch (error) {
          warnings.push(`Animation import '${name}': ${errorText(error)}`);
        }
      }
    }
    for (const kind of ["animation", "additive_animation"] as const)
      for (const node of assignments(owner.block, kind)) {
        if (node.value?.kind !== "block") continue;
        if (declarations.length >= 4096)
          throw new Error("Animation declarations exceed the 4096-clip preview limit.");
        declarations.push({ def: owner, node, kind });
      }
    visiting.delete(identity);
  };
  await collect(def, 0);
  return { declarations, warnings };
}

async function animations(
  ctx: Context,
  def: AssetDefinition
): Promise<{ clips: MeshAnimation[]; warnings: MeshPreviewWarning[] }> {
  const resolved = await animationDeclarations(ctx, def);
  const clips = new Map<string, MeshAnimation>();
  const warnings: MeshPreviewWarning[] = resolved.warnings.map((message) => ({
    kind: "unsupported",
    message,
  }));
  const retargetingSets = new Set<string>();
  for (const { def: owner, node, kind } of resolved.declarations) {
    if (node.value?.kind !== "block") continue;
    const referenceSkeleton = scalar(owner.block, "reference_skeleton");
    if (referenceSkeleton && referenceSkeleton !== def.name && !retargetingSets.has(owner.name)) {
      retargetingSets.add(owner.name);
      warnings.push({
        kind: "approximation",
        message: `Animation set '${owner.name}' uses recorded bone transforms; engine retargeting is approximated.`,
      });
    }
    const id = scalar(node.value, "id");
    const reference = scalar(node.value, "type");
    if (id && reference)
      clips.set(`${kind}:${id}`, {
        id,
        kind,
        resource: ctx.resource(owner.uri, reference),
        source: source(owner, node),
      });
  }
  return { clips: [...clips.values()], warnings };
}

async function animationOwners(ctx: Context, file: string, kind: "mesh" | "animation") {
  const candidates = await ctx.candidateAssets(file, kind === "animation");
  const owners = new Map<string, { def: AssetDefinition; animation?: string }>();
  let unreadable = 0;
  for (const uri of candidates.files) {
    let defs: AssetDefinition[];
    try {
      defs = await ctx.load(uri, false);
    } catch {
      unreadable++;
      continue;
    }
    for (const candidate of defs) {
      if (candidate.kind !== "pdxmesh") continue;
      const def = await ctx.find(candidate.name, "pdxmesh", defs, false);
      if (!def) continue;
      const { declarations: blocks } = await animationDeclarations(ctx, def, false);
      if (kind === "mesh") {
        const reference = scalar(def.block, "file");
        const resource = reference && resolveAssetPath(ctx.settings, def.uri, reference);
        if (blocks.length && resource && key(resource.fsPath) === key(file))
          owners.set(`${def.uri}:${def.name}`, { def });
      } else {
        for (const { def: owner, node } of blocks) {
          if (node.value?.kind !== "block") continue;
          const reference = scalar(node.value, "type");
          const id = scalar(node.value, "id");
          const resource = reference && resolveAssetPath(ctx.settings, owner.uri, reference);
          if (id && resource && key(resource.fsPath) === key(file))
            owners.set(`${def.uri}:${def.name}:${id}`, { def, animation: id });
        }
      }
    }
  }
  const limitations = [
    candidates.limitation,
    unreadable ? `${unreadable} asset files could not be read or parsed.` : undefined,
    kind === "animation" && ctx.settings.indexAssets === false
      ? "Asset indexing is disabled; only nearby and open asset files were checked."
      : undefined,
  ].filter(Boolean);
  return { owners: [...owners.values()], limitation: limitations.join(" ") };
}

async function readBinary(file: string, label: string): Promise<Uint8Array> {
  const stat = await fs.promises.stat(file);
  if (!stat.isFile()) throw new Error(`${label} source is not a file.`);
  if (stat.size > MAX_BYTES) throw new Error(`${label} file exceeds the 128 MiB preview limit.`);
  return fs.promises.readFile(file);
}

async function applyAnimation(scene: MeshPreviewScene, clip: MeshAnimation): Promise<void> {
  if (clip.kind === "additive_animation")
    throw new Error("Additive animation needs base-pose blending and cannot be played yet.");
  if (!clip.resource.fsPath) throw new Error(clip.resource.error ?? "Animation file is missing.");
  const decoded = decodeAnimation(await readBinary(clip.resource.fsPath, "Animation"));
  const bones = [...new Set(scene.skeletons.flatMap((skeleton) => skeleton.bones.map((bone) => bone.name)))];
  const matches = new Set<string>();
  let missing = 0;
  let values = 0;
  for (const track of decoded.tracks) {
    values +=
      (track.translations?.length ?? 0) + (track.rotations?.length ?? 0) + (track.scales?.length ?? 0);
    const match = matchAnimationBone(track.name, bones);
    if (match.error) throw new Error(match.error);
    if (!match.name) {
      missing++;
      continue;
    }
    if (matches.has(match.name)) throw new Error(`Several animation tracks resolve to bone '${match.name}'.`);
    matches.add(match.name);
  }
  if (!matches.size)
    throw new Error("Animation has no bones that match this mesh. Choose a compatible model.");
  if (values > MAX_GEOMETRY_VALUES)
    throw new Error("Animation exceeds the 12 million sample-value preview limit.");
  if (scene.skeletons.some((skeleton) => skeleton.bones.some((bone) => !bone.inverseBindTransform)))
    throw new Error("Animation needs inverse bind transforms that this mesh does not contain.");
  if (missing)
    scene.warnings.push({
      kind: "approximation",
      message: `${missing} animation tracks do not match this mesh and are ignored.`,
    });
  if (!scene.parts.some((part) => part.skin))
    scene.warnings.push({
      kind: "unsupported",
      message: "This mesh has no skin weights; only its skeleton and locators can animate.",
    });
  scene.animation = {
    id: clip.id,
    fps: decoded.fps,
    frameCount: decoded.frameCount,
    tracks: decoded.tracks.map((track) => ({
      ...track,
      translations: track.translations && Array.from(track.translations),
      rotations: track.rotations && Array.from(track.rotations),
      scales: track.scales && Array.from(track.scales),
    })),
  };
}

async function previewAnimationFile(
  params: MeshPreviewParams,
  file: string,
  ctx: Context,
  deps: MeshSceneDependencies
): Promise<MeshPreviewResult> {
  let meshUri = params.meshUri;
  let name = params.name;
  let animation = params.animation;
  let lookupLimitation: string | undefined;
  if (!meshUri) {
    const lookup = await animationOwners(ctx, file, "animation");
    lookupLimitation = lookup.limitation;
    const owners = lookup.owners.filter(
      (owner) => (!name || owner.def.name === name) && (!animation || owner.animation === animation)
    );
    const choices = lookup.owners.map((owner) => ({
      name: owner.def.name,
      kind: "pdxmesh",
      source: source(owner.def),
      animation: owner.animation,
    }));
    if (owners.length !== 1)
      return {
        ...(owners.length
          ? {}
          : {
              error: `No owning mesh definition was found for this animation. Choose a compatible .mesh or .asset file.${lookup.limitation ? " " + lookup.limitation : ""}`,
              meshRequired: true,
            }),
        choices,
        dependencies: [...ctx.dependencies, ...lookup.owners.map((owner) => owner.def.uri)],
      };
    meshUri = owners[0].def.uri;
    name = owners[0].def.name;
    animation = owners[0].animation;
  }
  if (URI.parse(meshUri).scheme !== "file" || !/\.(mesh|asset)$/i.test(URI.parse(meshUri).fsPath))
    throw new Error("Choose a .mesh or .asset file URI for the animation model.");
  const result = await computeMeshPreview({ uri: meshUri, name, vanilla: params.vanilla }, deps);
  if (!result.scene)
    return {
      ...result,
      dependencies: [...new Set([...ctx.dependencies, ...(result.dependencies ?? [])])],
      choices: result.choices?.map((choice) => ({ ...choice, animation })),
    };
  const scene = result.scene;
  for (const dependency of scene.dependencies) ctx.dependencies.add(dependency);
  if (lookupLimitation) scene.warnings.push({ kind: "approximation", message: lookupLimitation });
  const id = animation ?? path.basename(file, ".anim");
  const descriptor = scene.animations?.find(
    (clip) => clip.id === id && clip.resource.fsPath && key(clip.resource.fsPath) === key(file)
  );
  const clip: MeshAnimation = descriptor ?? {
    id,
    kind: "animation",
    resource: {
      reference: path.basename(file),
      fsPath: file,
      origin: assetRoots(ctx.settings).find(({ root }) => inside(root, file))?.label ?? "relative",
    },
  };
  // A declared additive owner must remain additive even with an explicit model.
  if (!descriptor) {
    const lookup = await animationOwners(ctx, file, "animation");
    for (const owner of lookup.owners) {
      const declared = (await animations(ctx, owner.def)).clips.find(
        (candidate) =>
          candidate.id === owner.animation &&
          candidate.resource.fsPath &&
          key(candidate.resource.fsPath) === key(file)
      );
      if (declared?.kind === "additive_animation")
        throw new Error("Additive animation needs base-pose blending and cannot be played yet.");
    }
  }
  await applyAnimation(scene, clip);
  scene.animations = scene.animations?.some((candidate) => candidate.id === clip.id)
    ? scene.animations
    : [...(scene.animations ?? []), clip];
  scene.dependencies = [...new Set([...scene.dependencies, ...ctx.dependencies, URI.file(file).toString()])];
  return { scene };
}

/** No editor capabilities are needed: all file origins and rendering limits are explicit data. */
export async function computeMeshPreview(
  params: MeshPreviewParams,
  deps: MeshSceneDependencies
): Promise<MeshPreviewResult> {
  if (!activeProfile().meshPreview)
    return { error: `Mesh preview has not been verified for ${activeProfile().name}.` };
  let failureDependencies: Set<string> | undefined;
  try {
    if (!params || typeof params.uri !== "string" || URI.parse(params.uri).scheme !== "file")
      throw new Error("Mesh preview requires a file URI.");
    if (params.name !== undefined && (typeof params.name !== "string" || params.name.length > 512))
      throw new Error("Invalid asset selection name.");
    if (params.kind !== undefined && (typeof params.kind !== "string" || params.kind.length > 64))
      throw new Error("Invalid asset selection kind.");
    if (
      params.animation !== undefined &&
      (typeof params.animation !== "string" || params.animation.length > 512)
    )
      throw new Error("Invalid animation selection ID.");
    if (params.meshUri !== undefined && typeof params.meshUri !== "string")
      throw new Error("Invalid animation model URI.");
    let file = URI.parse(params.uri).fsPath;
    const ext = path.extname(file).toLowerCase();
    if (ext !== ".mesh" && ext !== ".asset" && ext !== ".anim" && ext !== ".particle2")
      throw new Error("Select a .mesh, .asset, .anim or .particle2 file.");
    if (params.vanilla) file = baselineFile(file, deps.settings);
    const uri = URI.file(file).toString();
    const ctx = new Context(deps, file, !!params.vanilla);
    failureDependencies = ctx.dependencies;
    ctx.dependencies.add(uri);
    if (ext === ".anim") return await previewAnimationFile(params, file, ctx, deps);
    if (ext === ".particle2") {
      const text =
        !ctx.vanilla && deps.readText
          ? await deps.readText(file, MAX_PARTICLE_BYTES)
          : await readBoundedText(file, MAX_PARTICLE_BYTES, "Particle file");
      const particles = parseParticlePreview(text, uri, (reference) => ctx.resource(uri, reference));
      return {
        scene: {
          name: particles.name,
          source: particles.source,
          mesh: {
            reference: path.basename(file),
            fsPath: file,
            origin: assetRoots(ctx.settings).find(({ root }) => inside(root, file))?.label ?? "relative",
          },
          scale: 1,
          parts: [],
          skeletons: [],
          locators: [],
          attachments: [],
          warnings: particles.warnings,
          particles,
          dependencies: [...ctx.dependencies],
        },
      };
    }
    let selected: AssetDefinition | undefined;
    let meshDef: AssetDefinition | undefined;
    let animationDef: AssetDefinition | undefined;
    let animationLookupWarning: string | undefined;
    let local: AssetDefinition[] = [];
    if (ext === ".asset") {
      local = await ctx.load(uri);
      const localPreviewable = local.filter(
        (def): def is AssetDefinition & { kind: "pdxmesh" | "entity" } =>
          def.kind === "pdxmesh" || def.kind === "entity"
      );
      const previewable = localPreviewable.filter((def) =>
        scalar(def.block, def.kind === "pdxmesh" ? "file" : "pdxmesh")
      );
      const choices = previewable.map((def) => ({ name: def.name, kind: def.kind, source: source(def) }));
      if (!params.name && previewable.length > 1) return { choices };
      selected = params.name
        ? localPreviewable
            .filter((d) => d.name === params.name && (!params.kind || d.kind === params.kind))
            .at(-1)
        : (previewable[0] ?? (localPreviewable.length === 1 ? localPreviewable[0] : undefined));
      if (!selected && params.name)
        return {
          error: `No definition named '${params.name}' exists in this asset. Select a current definition.`,
          choices,
          dependencies: [...ctx.dependencies],
        };
      if (!selected)
        throw new Error(
          "This asset has no previewable pdxmesh or entity with a base mesh. Full entity assembly is not rendered in this version."
        );
      meshDef = selected;
      if (selected.kind === "entity") {
        const name = scalar(selected.block, "pdxmesh");
        if (!name)
          throw new Error(
            `Entity '${selected.name}' has no pdxmesh. Full entity assembly is not rendered in this version.`
          );
        meshDef = await ctx.find(name, "pdxmesh", local);
        if (!meshDef)
          throw new Error(
            `Cannot resolve pdxmesh '${name}'.${!assetIndexingEnabled(deps.settings) ? " Enable px.indexAssets to resolve definitions in other files." : " Check the asset index and configured content roots."}`
          );
      }
      animationDef = meshDef;
    } else {
      const lookup = await animationOwners(ctx, file, "mesh");
      animationLookupWarning = lookup.limitation;
      const owners = lookup.owners.filter((owner) => !params.name || owner.def.name === params.name);
      if (owners.length > 1 || (params.name && !owners.length))
        return {
          choices: lookup.owners.map((owner) => ({
            name: owner.def.name,
            kind: "pdxmesh",
            source: source(owner.def),
          })),
          ...(params.name
            ? { error: `No animation owner named '${params.name}' was found for this mesh.` }
            : {}),
          dependencies: [...ctx.dependencies, ...lookup.owners.map((owner) => owner.def.uri)],
        };
      animationDef = owners[0]?.def;
      if (animationDef) ctx.dependencies.add(animationDef.uri);
    }
    const reference = meshDef ? scalar(meshDef.block, "file") : file;
    if (!reference) throw new Error(`Pdxmesh '${meshDef?.name}' has no file path.`);
    const mesh: MeshResource = meshDef
      ? ctx.resource(meshDef.uri, reference)
      : {
          reference: path.basename(file),
          fsPath: file,
          origin: assetRoots(ctx.settings).find(({ root }) => inside(root, file))?.label ?? "relative",
        };
    if (!mesh.fsPath) throw new Error(mesh.error);
    const decoded = decodeMesh(await readBinary(mesh.fsPath, "Mesh"));
    let valueCount = 0;
    for (const shape of decoded.shapes)
      for (const part of shape.parts)
        valueCount +=
          part.positions.length +
          (part.normals?.length ?? 0) +
          (part.skin ? part.skin.boneIndices.length + part.skin.weights.length : 0) +
          part.indices.length +
          part.uvs.reduce((n, uv) => n + uv.length, 0);
    if (valueCount > MAX_GEOMETRY_VALUES)
      throw new Error("Mesh geometry exceeds the 12 million value preview limit.");
    const meshUri = URI.file(mesh.fsPath).toString();
    ctx.dependencies.add(meshUri);
    const resolvedAnimations = animationDef ? await animations(ctx, animationDef) : undefined;
    const scene: MeshPreviewScene = {
      name: selected?.name ?? path.basename(file),
      mesh,
      source: selected && source(selected),
      scale:
        (meshDef ? numeric(meshDef.block, "scale", 1) : 1) *
        (selected?.kind === "entity" ? numeric(selected.block, "scale", 1) : 1),
      parts: [],
      skeletons: [],
      locators: decoded.locators,
      attachments: [],
      warnings: resolvedAnimations?.warnings ?? [],
      dependencies: [],
      animations: resolvedAnimations?.clips ?? [],
    };
    if (animationLookupWarning)
      scene.warnings.push({ kind: "approximation", message: animationLookupWarning });
    const materialDefs = [meshDef, selected?.kind === "entity" ? selected : undefined].filter(
      (def): def is AssetDefinition => !!def
    );
    for (const shape of decoded.shapes) {
      const skeletonIndex = scene.skeletons.length;
      if (shape.skeleton.length) scene.skeletons.push({ name: shape.name, bones: shape.skeleton });
      for (const [partIndex, part] of shape.parts.entries()) {
        let shader = part.material?.shader;
        let materialSource = meshDef && source(meshDef);
        // Binary debug/test_cube.mesh and its .asset use diff/n/spec for these slots.
        const slots: Record<string, string> = { diff: "diffuse", n: "normal", spec: "specular" };
        const references = new Map(
          Object.entries(part.material?.textures ?? {}).map(([slot, ref]) => [
            slots[slot] ?? slot,
            { ref, uri: meshUri },
          ])
        );
        for (const def of materialDefs) {
          const override = assignments(def.block, "meshsettings")
            .filter(
              (node) =>
                node.value?.kind === "block" &&
                scalar(node.value, "name") === shape.name &&
                numeric(node.value, "index", 0) === partIndex
            )
            .at(-1);
          if (override?.value?.kind !== "block") continue;
          shader = scalar(override.value, "shader") ?? shader;
          for (const [slot, ref] of Object.entries(textureOverrides(override.value)))
            references.set(slot, { ref, uri: def.uri });
          materialSource = source(def, override);
        }
        const warnings: MeshPreviewWarning[] = [
          {
            kind: "approximation",
            message: shader
              ? `Shader '${shader}' uses diffuse RGB only; normal/specular effects and transparency are omitted.`
              : "Diffuse RGB only; normal/specular effects and transparency are omitted.",
          },
        ];
        if (part.skin) {
          const bones = new Set(shape.skeleton.map((bone) => bone.index));
          if (!bones.size) throw new Error(`Skinned part '${part.name}' has no skeleton.`);
          for (let i = 0; i < part.skin.weights.length; i++)
            if (part.skin.weights[i] > 0 && !bones.has(part.skin.boneIndices[i]))
              throw new Error(
                `Skinned part '${part.name}' references missing bone ${part.skin.boneIndices[i]}.`
              );
        }
        const textures: MeshTexture[] = [...references].map(([slot, entry]) => {
          const resource = ctx.resource(entry.uri, entry.ref);
          if (resource.error) warnings.push({ kind: "missing", message: resource.error });
          return { slot, ...resource };
        });
        scene.parts.push({
          id: `${shape.name}:${shape.lod}:${partIndex}`,
          name: part.name,
          lod: shape.lod,
          positions: Array.from(part.positions),
          normals: part.normals && Array.from(part.normals),
          uvs: part.uvs.map((uv) => Array.from(uv)),
          indices: Array.from(part.indices),
          skin: part.skin && {
            skeleton: skeletonIndex,
            stride: part.skin.stride,
            boneIndices: Array.from(part.skin.boneIndices),
            weights: Array.from(part.skin.weights),
          },
          shader,
          textures,
          source: materialSource,
          warnings,
        });
      }
    }
    if (selected?.kind === "entity") {
      for (const node of assignments(selected.block, "locator")) {
        if (node.value?.kind !== "block") continue;
        const name = scalar(node.value, "name");
        if (name)
          scene.locators.push({
            name,
            position: vector(node.value, "position"),
            rotation: vector(node.value, "rotation"),
          });
      }
      for (const node of assignments(selected.block, "attach")) {
        if (node.value?.kind !== "block") continue;
        for (const entry of assignments(node.value)) {
          if (entry.value?.kind !== "scalar") continue;
          const entity = entry.value.text;
          const attachment = await ctx.find(entity, "entity", local);
          scene.attachments.push({
            locator: entry.key.text,
            entity,
            source: attachment ? source(attachment) : source(selected, entry),
            status: attachment ? "not rendered" : "missing",
          });
          if (!attachment)
            scene.warnings.push({
              kind: "missing",
              message: `Attachment entity '${entity}' could not be resolved.`,
            });
        }
      }
      scene.warnings.push({
        kind: "unsupported",
        message: "Full entity assembly is not rendered. Attachments and state events are omitted.",
      });
    }
    if (params.animation) {
      const candidates = scene.animations?.filter((clip) => clip.id === params.animation) ?? [];
      try {
        if (candidates.length !== 1)
          throw new Error(
            candidates.length
              ? `Animation ID '${params.animation}' is ambiguous.`
              : `No animation named '${params.animation}' is declared by this mesh.`
          );
        await applyAnimation(scene, candidates[0]);
      } catch (error) {
        scene.warnings.push({
          kind: candidates[0]?.resource.error || !candidates.length ? "missing" : "unsupported",
          message: errorText(error),
        });
      }
    }
    scene.dependencies = [...ctx.dependencies];
    return { scene };
  } catch (error) {
    return {
      error: errorText(error),
      ...(failureDependencies ? { dependencies: [...failureDependencies] } : {}),
    };
  }
}

/** Indexed references for names; bounded indexed asset reads for binary paths. No recursive scan. */
export async function computeMeshUsages(
  params: MeshPreviewParams,
  deps: MeshSceneDependencies
): Promise<MeshUsagesResult> {
  const sources: MeshSource[] = [];
  const limitations: string[] = [];
  if (!activeProfile().meshPreview)
    return { sources, limitation: `Mesh preview has not been verified for ${activeProfile().name}.` };
  const indexingNote = assetIndexingLimitation(deps.settings);
  if (indexingNote) limitations.push(indexingNote);
  try {
    if (!params || typeof params.uri !== "string" || URI.parse(params.uri).scheme !== "file")
      throw new Error("Mesh usages require a file URI.");
    let file = URI.parse(params.uri).fsPath;
    if (params.vanilla) file = baselineFile(file, deps.settings);
    const ctx = new Context(deps, file, !!params.vanilla);
    const extension = path.extname(file).toLowerCase();
    if (extension === ".asset" && params.name) {
      for (const ref of deps.refIndex.lookup(params.name)) {
        if (!ref.kinds.includes("asset")) continue;
        sources.push({
          uri: URI.file(ref.file).toString(),
          line: ref.line,
          character: ref.startChar,
          name: params.name,
        });
        if (sources.length === MAX_USAGES) {
          limitations.push(`Results are limited to ${MAX_USAGES} indexed usage sites.`);
          break;
        }
      }
      limitations.push(
        "Named usages cover the workspace reference index; vanilla references are not scanned."
      );
    } else if (extension === ".anim") {
      const lookup = await animationOwners(ctx, file, "animation");
      const unique = new Map<string, MeshSource>();
      for (const owner of lookup.owners) unique.set(`${owner.def.uri}:${owner.def.name}`, source(owner.def));
      sources.push(...[...unique.values()].slice(0, MAX_USAGES));
      if (unique.size > MAX_USAGES) limitations.push(`Results are limited to ${MAX_USAGES} usage sites.`);
      if (lookup.limitation) limitations.push(lookup.limitation);
    } else if (extension === ".particle2") {
      const candidates = await ctx.candidateAssets(file, true);
      if (candidates.limitation) limitations.push(candidates.limitation);
      let unreadable = 0;
      const seen = new Set<string>();
      for (const assetUri of candidates.files) {
        let defs: AssetDefinition[];
        try {
          defs = await ctx.load(assetUri, false);
        } catch {
          unreadable++;
          continue;
        }
        for (const candidate of defs) {
          if (candidate.kind !== "entity") continue;
          const def = await ctx.find(candidate.name, "entity", defs, false);
          if (!def) continue;
          for (const state of assignments(def.block, "state")) {
            if (state.value?.kind !== "block") continue;
            for (const event of assignments(state.value)) {
              if (
                (event.key.text !== "event" && event.key.text !== "start_event") ||
                event.value?.kind !== "block"
              )
                continue;
              for (const particle of assignments(event.value, "particle")) {
                if (particle.value?.kind !== "scalar") continue;
                const resource = resolveAssetPath(
                  ctx.settings,
                  def.uri,
                  `gfx/particles/${particle.value.text}.particle2`
                );
                const identity = `${def.uri}:${particle.range.start}`;
                if (resource && key(resource.fsPath) === key(file) && !seen.has(identity)) {
                  seen.add(identity);
                  sources.push(source(def, particle));
                }
                if (sources.length === MAX_USAGES) break;
              }
              if (sources.length === MAX_USAGES) break;
            }
            if (sources.length === MAX_USAGES) break;
          }
          if (sources.length === MAX_USAGES) break;
        }
        if (sources.length === MAX_USAGES) {
          limitations.push(`Results are limited to ${MAX_USAGES} usage sites.`);
          break;
        }
      }
      if (unreadable) limitations.push(`${unreadable} asset files could not be read or parsed.`);
    } else if (extension === ".mesh") {
      const files = new Map<string, string>();
      if (!params.vanilla)
        for (const doc of deps.openAssets?.() ?? []) files.set(key(URI.parse(doc.uri).fsPath), doc.uri);
      if (assetIndexingEnabled(deps.settings)) {
        for (const def of deps.index.all()) {
          if (def.kind !== "asset" || (params.vanilla && def.source !== "vanilla")) continue;
          const effective = ctx.effectiveUri(def.file);
          files.set(key(URI.parse(effective).fsPath), effective);
          if (files.size > MAX_USAGE_FILES) break;
        }
      }
      if (files.size > MAX_USAGE_FILES)
        limitations.push(`Lookup is limited to ${MAX_USAGE_FILES} indexed asset files.`);
      let examined = 0;
      let unreadable = 0;
      for (const assetUri of files.values()) {
        if (++examined > MAX_USAGE_FILES) break;
        let defs: AssetDefinition[];
        try {
          defs = await ctx.load(assetUri);
        } catch {
          unreadable++;
          continue;
        }
        for (const def of defs) {
          if (def.kind !== "pdxmesh") continue;
          const ref = scalar(def.block, "file");
          const resolved = ref && resolveAssetPath(ctx.settings, assetUri, ref);
          if (resolved && key(resolved.fsPath) === key(file)) sources.push(source(def));
          if (sources.length === MAX_USAGES) break;
        }
        if (sources.length === MAX_USAGES) {
          limitations.push(`Results are limited to ${MAX_USAGES} usage sites.`);
          break;
        }
      }
      if (unreadable) limitations.push(`${unreadable} asset files could not be read or parsed.`);
    } else {
      limitations.push("Find usages requires a .mesh, .anim, .particle2 or named .asset definition.");
    }
  } catch (error) {
    limitations.push(errorText(error));
  }
  return { sources, ...(limitations.length ? { limitation: limitations.join(" ") } : {}) };
}
