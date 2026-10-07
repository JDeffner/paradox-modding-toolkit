// Format facts: FFmpeg libavformat/bink.c, vgmstream src/meta/fsb5.c,
// Microsoft OpenType specification. No decoder or event engine is included.
export class MediaFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MediaFormatError";
  }
}

export const MAX_MEDIA_BYTES = 512 * 1024 * 1024;
const MAX_SAMPLES = 100_000;
const MAX_STRING_BYTES = 4096;

class Reader {
  readonly view: DataView;
  constructor(readonly bytes: Uint8Array) {
    if (bytes.byteLength > MAX_MEDIA_BYTES)
      throw new MediaFormatError("Media file exceeds the 512 MiB inspection limit.");
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  extent(offset: number, size: number, end = this.bytes.length): void {
    if (
      !Number.isSafeInteger(offset) ||
      !Number.isSafeInteger(size) ||
      offset < 0 ||
      size < 0 ||
      offset > end ||
      size > end - offset
    )
      throw new MediaFormatError("Truncated or out-of-bounds media data.");
  }
  u16(offset: number, little = true): number {
    this.extent(offset, 2);
    return this.view.getUint16(offset, little);
  }
  u32(offset: number, little = true): number {
    this.extent(offset, 4);
    return this.view.getUint32(offset, little);
  }
  tag(offset: number): string {
    this.extent(offset, 4);
    return String.fromCharCode(...this.bytes.subarray(offset, offset + 4));
  }
}

export interface BinkInfo {
  kind: "bink2";
  signature: string;
  width: number;
  height: number;
  frameCount: number;
  fpsNumerator: number;
  fpsDenominator: number;
  durationSeconds: number;
  audioTrackCount: number;
}

export function inspectBink(bytes: Uint8Array): BinkInfo {
  const r = new Reader(bytes);
  r.extent(0, 44);
  const signature = r.tag(0);
  if (!/^KB2[a-k]$/.test(signature))
    throw new MediaFormatError("Unsupported Bink signature. Expected a Bink 2 file.");
  if (r.u32(4) + 8 !== bytes.length)
    throw new MediaFormatError("Bink declared size does not match the file.");
  const frameCount = r.u32(8),
    width = r.u32(20),
    height = r.u32(24);
  const fpsNumerator = r.u32(28),
    fpsDenominator = r.u32(32),
    audioTrackCount = r.u32(40);
  if (
    !frameCount ||
    frameCount > 1_000_000 ||
    !width ||
    !height ||
    width > 16384 ||
    height > 16384 ||
    !fpsNumerator ||
    !fpsDenominator ||
    audioTrackCount > 256
  )
    throw new MediaFormatError("Invalid Bink dimensions, frame count, frame rate or audio track count.");
  if (r.u32(12) > bytes.length) throw new MediaFormatError("Invalid Bink maximum frame size.");
  const index = 44 + (/[ijk]$/.test(signature) ? 4 : 0) + audioTrackCount * 12;
  r.extent(index, (frameCount + 1) * 4);
  let previous = 0;
  for (let i = 0; i <= frameCount; i++) {
    const at = r.u32(index + i * 4) & 0xfffffffe;
    // Unsigned arithmetic preserves large offsets instead of sign-extending them.
    const offset = at >>> 0;
    if (offset < index + (frameCount + 1) * 4 || offset > bytes.length || (i > 0 && offset <= previous))
      throw new MediaFormatError("Invalid Bink frame index.");
    previous = offset;
  }
  return {
    kind: "bink2",
    signature,
    width,
    height,
    frameCount,
    fpsNumerator,
    fpsDenominator,
    durationSeconds: (frameCount * fpsDenominator) / fpsNumerator,
    audioTrackCount,
  };
}

export interface FsbSample {
  index: number;
  name?: string;
  channels: number;
  sampleRate: number;
  sampleCount: number;
  durationSeconds: number;
  dataOffset: number;
  byteLength: number;
}
export interface FsbInfo {
  offset: number;
  byteLength: number;
  version: number;
  codec: number;
  codecName: string;
  samples: FsbSample[];
}
export interface BankInfo {
  kind: "fmod-bank" | "fsb5";
  byteLength: number;
  banks: FsbInfo[];
}
const CODECS = [
  "None",
  "PCM8",
  "PCM16",
  "PCM24",
  "PCM32",
  "PCM float",
  "GC ADPCM",
  "IMA ADPCM",
  "VAG",
  "HEVAG",
  "XMA",
  "MPEG",
  "CELT",
  "ATRAC9",
  "XWMA",
  "Vorbis",
  "FADPCM",
  "Opus",
];
const RATES = [4000, 8000, 11000, 11025, 16000, 22050, 24000, 32000, 44100, 48000, 96000];

function inspectFsb(r: Reader, offset: number, end: number): FsbInfo {
  r.extent(offset, 28, end);
  const version = r.u32(offset + 4);
  if (version !== 0 && version !== 1) throw new MediaFormatError("Unsupported FSB5 version.");
  const header = version === 1 ? 60 : 64;
  const count = r.u32(offset + 8),
    headers = r.u32(offset + 12),
    names = r.u32(offset + 16),
    data = r.u32(offset + 20),
    codec = r.u32(offset + 24);
  const byteLength = header + headers + names + data;
  r.extent(offset, byteLength, end);
  if (count > MAX_SAMPLES || headers < count * 8 || (names > 0 && names < count * 4))
    throw new MediaFormatError("Invalid FSB5 sample count or tables.");
  const headerEnd = offset + header + headers,
    nameStart = headerEnd,
    dataStart = nameStart + names;
  const samples: FsbSample[] = [];
  let cursor = offset + header;
  for (let i = 0; i < count; i++) {
    r.extent(cursor, 8, headerEnd);
    const packed = r.view.getBigUint64(cursor, true);
    cursor += 8;
    const dataOffset = Number((packed >> 7n) & 0x7ffffffn) * 32;
    const sampleCount = Number(packed >> 34n);
    let channels = [1, 2, 6, 8][Number((packed >> 5n) & 3n)];
    let sampleRate = RATES[Number((packed >> 1n) & 15n)];
    let layers = 1;
    let more = Boolean(packed & 1n),
      extraCount = 0;
    while (more) {
      if (++extraCount > 256) throw new MediaFormatError("Too many FSB5 sample metadata chunks.");
      r.extent(cursor, 4, headerEnd);
      const extra = r.u32(cursor),
        size = (extra >>> 1) & 0xffffff,
        type = extra >>> 25;
      more = Boolean(extra & 1);
      cursor += 4;
      r.extent(cursor, size, headerEnd);
      if (type === 1) {
        r.extent(cursor, 1, cursor + size);
        channels = r.bytes[cursor];
      }
      if (type === 2) {
        r.extent(cursor, 4, cursor + size);
        sampleRate = r.u32(cursor);
      }
      if (type === 14) {
        r.extent(cursor, 4, cursor + size);
        layers = r.u32(cursor);
      }
      cursor += size;
    }
    channels *= layers;
    if (
      !channels ||
      channels > 32 ||
      !sampleRate ||
      sampleRate > 384000 ||
      dataOffset > data ||
      (i > 0 && dataOffset < samples[i - 1].dataOffset)
    )
      throw new MediaFormatError("Invalid FSB5 sample format or data offset.");
    let name: string | undefined;
    if (names) {
      const relative = r.u32(nameStart + i * 4);
      if (relative < count * 4 || relative >= names)
        throw new MediaFormatError("Invalid FSB5 sample name offset.");
      const start = nameStart + relative;
      let stop = start;
      while (stop < dataStart && stop - start <= MAX_STRING_BYTES && r.bytes[stop] !== 0) stop++;
      if (stop === dataStart || stop - start > MAX_STRING_BYTES)
        throw new MediaFormatError("Invalid or oversized FSB5 sample name.");
      try {
        name = new TextDecoder("utf-8", { fatal: true }).decode(r.bytes.subarray(start, stop));
      } catch {
        throw new MediaFormatError("Invalid UTF-8 FSB5 sample name.");
      }
    }
    samples.push({
      index: i,
      name,
      channels,
      sampleRate,
      sampleCount,
      durationSeconds: sampleCount / sampleRate,
      dataOffset,
      byteLength: 0,
    });
  }
  for (let i = 0; i < samples.length; i++)
    samples[i].byteLength = (samples[i + 1]?.dataOffset ?? data) - samples[i].dataOffset;
  return { offset, byteLength, version, codec, codecName: CODECS[codec] ?? `Unknown (${codec})`, samples };
}

export function inspectBank(bytes: Uint8Array): BankInfo {
  const r = new Reader(bytes);
  const banks: FsbInfo[] = [];
  if (r.tag(0) === "FSB5") {
    const bank = inspectFsb(r, 0, bytes.length);
    if (bank.byteLength !== bytes.length) throw new MediaFormatError("FSB5 size does not match the file.");
    return { kind: "fsb5", byteLength: bytes.length, banks: [bank] };
  }
  r.extent(0, 12);
  if (r.tag(0) !== "RIFF" || r.tag(8) !== "FEV ")
    throw new MediaFormatError("Unsupported bank format. Expected RIFF/FEV or FSB5.");
  if (r.u32(4) + 8 !== bytes.length) throw new MediaFormatError("RIFF bank size does not match the file.");
  let chunks = 0;
  let totalSamples = 0;
  function walk(start: number, end: number, depth: number): void {
    if (depth > 32) throw new MediaFormatError("RIFF nesting exceeds the inspection limit.");
    for (let cursor = start; cursor < end;) {
      if (++chunks > 100_000) throw new MediaFormatError("RIFF chunk count exceeds the inspection limit.");
      r.extent(cursor, 8, end);
      const tag = r.tag(cursor),
        size = r.u32(cursor + 4),
        payload = cursor + 8,
        stop = payload + size;
      r.extent(payload, size, end);
      if (tag === "LIST") {
        r.extent(payload, 4, stop);
        walk(payload + 4, stop, depth + 1);
      }
      // Installed Studio banks store FSB5 after a short SND prefix. Search only
      // validated SND payloads, skip complete FSB extents, never compressed data.
      if (tag === "SND ") {
        for (let at = payload; at + 4 <= stop; at++) {
          if (r.bytes[at] !== 70 || r.tag(at) !== "FSB5") continue;
          if (banks.length >= 256) throw new MediaFormatError("Too many embedded FSB5 banks.");
          const bank = inspectFsb(r, at, stop);
          totalSamples += bank.samples.length;
          if (totalSamples > MAX_SAMPLES)
            throw new MediaFormatError("Bank sample count exceeds the inspection limit.");
          banks.push(bank);
          at += bank.byteLength - 1;
        }
      }
      cursor = stop + (size & 1);
      if (cursor > end) throw new MediaFormatError("Missing RIFF chunk padding.");
    }
  }
  walk(12, bytes.length, 0);
  return { kind: "fmod-bank", byteLength: bytes.length, banks };
}

export interface FontInfo {
  kind: "truetype" | "opentype";
  family?: string;
  style?: string;
  fullName?: string;
  tables: { tag: string; offset: number; byteLength: number }[];
}
export function inspectFont(bytes: Uint8Array): FontInfo {
  const r = new Reader(bytes);
  r.extent(0, 12);
  const signature = r.tag(0);
  const kind =
    signature === "OTTO"
      ? "opentype"
      : r.u32(0, false) === 0x10000 || signature === "true"
        ? "truetype"
        : undefined;
  if (!kind)
    throw new MediaFormatError("Unsupported font format. Expected a TrueType or OpenType sfnt font.");
  const count = r.u16(4, false);
  if (!count || count > 4096) throw new MediaFormatError("Invalid font table count.");
  r.extent(12, count * 16);
  const tables: FontInfo["tables"] = [];
  for (let i = 0; i < count; i++) {
    const at = 12 + i * 16,
      tag = r.tag(at),
      offset = r.u32(at + 8, false),
      byteLength = r.u32(at + 12, false);
    r.extent(offset, byteLength);
    if (offset < 12 + count * 16 || tables.some((t) => t.tag === tag))
      throw new MediaFormatError("Invalid or duplicate font table.");
    tables.push({ tag, offset, byteLength });
  }
  const result: FontInfo = { kind, tables };
  const name = tables.find((t) => t.tag === "name");
  if (!name) return result;
  const start = name.offset,
    end = start + name.byteLength;
  r.extent(start, 6, end);
  const format = r.u16(start, false),
    records = r.u16(start + 2, false),
    strings = start + r.u16(start + 4, false);
  if (format > 1 || records > 4096) throw new MediaFormatError("Unsupported font name table.");
  r.extent(start + 6, records * 12, end);
  if (strings < start + 6 + records * 12 || strings > end)
    throw new MediaFormatError("Invalid font name string storage.");
  const values = new Map<number, { text: string; rank: number }>();
  for (let i = 0; i < records; i++) {
    const at = start + 6 + i * 12,
      platform = r.u16(at, false),
      language = r.u16(at + 4, false),
      id = r.u16(at + 6, false),
      length = r.u16(at + 8, false),
      offset = strings + r.u16(at + 10, false);
    r.extent(offset, length, end);
    if (length > MAX_STRING_BYTES) throw new MediaFormatError("Font name exceeds the inspection limit.");
    if (![1, 2, 4, 16, 17].includes(id) || (platform !== 0 && platform !== 3)) continue;
    if (length % 2) throw new MediaFormatError("Invalid UTF-16 font name.");
    let text = "";
    for (let j = 0; j < length; j += 2) text += String.fromCharCode(r.u16(offset + j, false));
    const rank = language === 0x409 ? 2 : platform === 0 ? 1 : 0;
    if (!values.has(id) || values.get(id)!.rank < rank)
      values.set(id, { text: text.replace(/\0/g, ""), rank });
  }
  result.family = values.get(16)?.text ?? values.get(1)?.text;
  result.style = values.get(17)?.text ?? values.get(2)?.text;
  result.fullName = values.get(4)?.text;
  return result;
}
