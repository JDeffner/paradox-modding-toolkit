/**
 * PDX animation record layout is documented by Ross-G's GPL-3.0 IO PDX MESH:
 * https://github.com/ross-g/io_pdx_mesh/blob/master/pdx_data.py
 * Installed animation clips confirm fractional FPS and frame-major channel packing.
 */
import { child, MAX_BYTES, MeshDecodeError, Reader, type Property } from "./binary";

export interface AnimationTrack {
  /** Original file name, including namespace and duplicates. Matching belongs to the viewer. */
  name: string;
  translation: number[];
  /** Quaternion order is x, y, z, w. */
  rotation: number[];
  /** Uniform file scales are expanded to x, y, z. */
  scale: number[];
  /** Samples replace the corresponding local default channel, rather than adding to it. */
  translations?: Float32Array;
  rotations?: Float32Array;
  scales?: Float32Array;
}

export interface DecodedAnimation {
  fps: number;
  frameCount: number;
  tracks: AnimationTrack[];
}

const MAX_FRAMES = 100_000;
const MAX_TRACKS = 4096;
type Channel = "t" | "q" | "s";

interface TrackLayout {
  track: AnimationTrack;
  mask: string;
  scaleWidth: number;
}

function quaternion(reader: Reader, values: ArrayLike<number>, offset: number): void {
  const squaredLength = values[0] ** 2 + values[1] ** 2 + values[2] ** 2 + values[3] ** 2;
  if (!Number.isFinite(squaredLength) || squaredLength < 1e-12) {
    reader.fail("Invalid animation quaternion", offset);
  }
}

/** Decode absolute local bone channels in source coordinates. Throws MeshDecodeError. */
export function decodeAnimation(bytes: Uint8Array): DecodedAnimation {
  if (bytes.length > MAX_BYTES) throw new MeshDecodeError("Animation exceeds the 128 MiB preview limit", 0);
  if (bytes.length < 4 || bytes[0] !== 64 || bytes[1] !== 64 || bytes[2] !== 98 || bytes[3] !== 64) {
    throw new MeshDecodeError("Unsupported animation header; expected binary @@b@", 0);
  }
  const reader = new Reader(bytes);
  const root = reader.tree();
  const asset = root.properties.get("pdxasset");
  if (!asset || asset.type !== "i" || asset.count < 1 || asset.count > 16) {
    reader.fail("Invalid animation pdxasset values", asset?.offset ?? 4);
  }
  const info = child(reader, root, "info") ?? reader.fail("Missing animation info", 4);
  const fps = reader.vector(info, "fps", 1)?.[0] ?? reader.fail("Missing animation FPS", info.offset);
  if (fps <= 0) reader.fail("Animation FPS must be positive", info.properties.get("fps")!.offset);
  const frameCount = reader.scalar(info, "sa", true)!;
  if (frameCount < 1 || frameCount > MAX_FRAMES)
    reader.fail("Animation frame count exceeds the supported range", info.offset);
  const boneCount = reader.scalar(info, "j", true)!;
  if (boneCount < 1 || boneCount > MAX_TRACKS || boneCount !== info.children.length) {
    reader.fail("Animation bone count does not match supported tracks", info.offset);
  }
  const layouts = info.children.map((node): TrackLayout => {
    const mask =
      reader.string(node, "sa") ?? reader.fail(`Missing animation channels for '${node.name}'`, node.offset);
    if (!/^[tqs]*$/.test(mask) || new Set(mask).size !== mask.length)
      reader.fail("Invalid animation channel mask", node.offset);
    const translation =
      reader.vector(node, "t", 3) ?? reader.fail("Missing animation translation", node.offset);
    const rotation = reader.vector(node, "q", 4) ?? reader.fail("Missing animation rotation", node.offset);
    quaternion(reader, rotation, node.properties.get("q")!.offset);
    const scaleProperty = node.properties.get("s");
    if (!scaleProperty || (scaleProperty.count !== 1 && scaleProperty.count !== 3)) {
      reader.fail("Animation scale must have one or three values", scaleProperty?.offset ?? node.offset);
    }
    const scaleValues = reader.floats(node, "s", true)!;
    const scale = scaleValues.length === 1 ? Array<number>(3).fill(scaleValues[0]) : Array.from(scaleValues);
    return {
      track: { name: node.name, translation, rotation, scale },
      mask,
      scaleWidth: scaleValues.length,
    };
  });

  // Validate all counts and the expanded output budget before allocating sampled tracks.
  const samples = child(reader, root, "samples");
  const packed = new Map<Channel, Property>();
  let outputBytes = 0;
  for (const channel of ["t", "q", "s"] as const) {
    let stride = 0;
    for (const layout of layouts) {
      if (!layout.mask.includes(channel)) continue;
      stride += channel === "t" ? 3 : channel === "q" ? 4 : layout.scaleWidth;
      outputBytes += frameCount * (channel === "q" ? 4 : 3) * 4;
    }
    const property = samples?.properties.get(channel);
    if (property && (property.type !== "f" || property.count !== frameCount * stride)) {
      reader.fail(`Animation '${channel}' sample count does not match frames and channels`, property.offset);
    }
    if (stride && !property)
      reader.fail(`Missing animation '${channel}' samples`, samples?.offset ?? info.offset);
    if (property) packed.set(channel, property);
  }
  if (outputBytes > MAX_BYTES)
    reader.fail("Expanded animation exceeds the 128 MiB preview limit", info.offset);
  for (const layout of layouts) {
    if (layout.mask.includes("t")) layout.track.translations = new Float32Array(frameCount * 3);
    if (layout.mask.includes("q")) layout.track.rotations = new Float32Array(frameCount * 4);
    if (layout.mask.includes("s")) layout.track.scales = new Float32Array(frameCount * 3);
  }
  for (const channel of ["t", "q", "s"] as const) {
    const property = packed.get(channel);
    if (!property) continue;
    // Pre-filter participating tracks so sparse clips scale with active tracks, not total bones.
    const active = layouts
      .filter((layout) => layout.mask.includes(channel))
      .map((layout) => ({
        destination:
          channel === "t"
            ? layout.track.translations!
            : channel === "q"
              ? layout.track.rotations!
              : layout.track.scales!,
        width: channel === "t" ? 3 : channel === "q" ? 4 : layout.scaleWidth,
      }));
    const outputWidth = channel === "q" ? 4 : 3;
    let offset = property.offset;
    for (let frame = 0; frame < frameCount; frame++) {
      const start = frame * outputWidth;
      for (const entry of active) {
        const { destination, width } = entry;
        for (let component = 0; component < width; component++) {
          const value = reader.view.getFloat32(offset, true);
          if (!Number.isFinite(value)) reader.fail(`Non-finite animation '${channel}' sample`, offset);
          destination[start + component] = value;
          offset += 4;
        }
        if (channel === "s" && width === 1) destination.fill(destination[start], start + 1, start + 3);
        if (channel === "q") quaternion(reader, destination.subarray(start, start + 4), offset - 16);
      }
    }
  }
  return { fps, frameCount, tracks: layouts.map((layout) => layout.track) };
}
