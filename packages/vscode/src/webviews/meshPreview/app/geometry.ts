import type { MeshPreviewPart } from "@px-lsp/protocol/meshPreview";

/** The source is Y-up and left-handed. Reflect Z and preserve the measured winding. */
export function renderGeometry(part: MeshPreviewPart): {
  positions: Float32Array;
  normals?: Float32Array;
  uv?: Float32Array;
  indices: Uint32Array;
} {
  const reflect = (values: number[]) =>
    Float32Array.from(values, (value, index) => (index % 3 === 2 ? -value : value));
  const indices = Uint32Array.from(part.indices);
  for (let i = 0; i < indices.length; i += 3) {
    [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]];
  }
  return {
    positions: reflect(part.positions),
    normals: part.normals ? reflect(part.normals) : undefined,
    uv: part.uvs[0]
      ? Float32Array.from(part.uvs[0], (value, index) => (index % 2 ? 1 - value : value))
      : undefined,
    indices,
  };
}

export function partDimensions(parts: MeshPreviewPart[]): number[] {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const part of parts) {
    for (let i = 0; i < part.positions.length; i++) {
      min[i % 3] = Math.min(min[i % 3], part.positions[i]);
      max[i % 3] = Math.max(max[i % 3], part.positions[i]);
    }
  }
  return min.map((value, axis) => (Number.isFinite(value) ? max[axis] - value : 0));
}

/** RGB/alpha inspection shows stored channels, without assigning game shader meanings. */
export function inspectChannel(pixels: Uint8ClampedArray, channel: string): void {
  const index = { r: 0, g: 1, b: 2, a: 3 }[channel];
  if (index === undefined) return;
  for (let i = 0; i < pixels.length; i += 4) {
    const value = pixels[i + index];
    pixels[i] = pixels[i + 1] = pixels[i + 2] = value;
    pixels[i + 3] = 255;
  }
}
