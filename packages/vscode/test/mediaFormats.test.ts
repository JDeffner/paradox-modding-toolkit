import { describe, expect, it } from "vitest";
import { inspectBank, inspectBink, inspectFont, MediaFormatError } from "../src/media/formats";
import { bankFixture, binkFixture, fontFixture, fsbFixture, riffChunk } from "./mediaFixtures";

describe("media format inspection", () => {
  it("reads Bink2 dimensions, frame rate and duration from a validated index", () => {
    expect(inspectBink(binkFixture())).toMatchObject({
      signature: "KB2j",
      width: 803,
      height: 312,
      frameCount: 78,
      durationSeconds: 5.2,
      audioTrackCount: 0,
    });
  });
  it.each([4, 8, 20, 24, 28, 32, 40, 48])("rejects a corrupt Bink field at %i", (offset) => {
    const bytes = binkFixture();
    bytes.writeUInt32LE(offset === 28 || offset === 32 ? 0 : 0xffffffff, offset);
    expect(() => inspectBink(bytes)).toThrow(MediaFormatError);
  });
  it("reports unsupported video input", () => {
    const bytes = binkFixture();
    bytes.write("BIKi");
    expect(() => inspectBink(bytes)).toThrow("Unsupported Bink");
  });
  it("reads embedded FSB names and distinguishes two banks", () => {
    const bytes = bankFixture(fsbFixture(), fsbFixture(["different"]));
    const info = inspectBank(bytes);
    expect(info.banks).toHaveLength(2);
    expect(info.banks[0]).toMatchObject({ version: 1, codecName: "Vorbis" });
    expect(info.banks[0].samples[0]).toMatchObject({
      index: 0,
      name: "sample one",
      sampleRate: 48000,
      channels: 2,
      sampleCount: 48000,
      durationSeconds: 1,
      dataOffset: 0,
      byteLength: 32,
    });
    expect(info.banks[1].samples[0].name).toBe("different");
    expect(bytes.subarray(info.banks[1].offset, info.banks[1].offset + info.banks[1].byteLength)).toEqual(
      fsbFixture(["different"])
    );
  });
  it("does not confuse a magic string in unrelated RIFF chunks with a sample bank", () => {
    const payload = Buffer.concat([Buffer.from("FEV "), riffChunk("TEXT", Buffer.from("FSB5 unrelated"))]);
    expect(inspectBank(riffChunk("RIFF", payload)).banks).toEqual([]);
  });
  it("validates nested RIFF extents and padding", () => {
    const list = riffChunk("LIST", Buffer.concat([Buffer.from("TEST"), riffChunk("SND ", fsbFixture())]));
    const bytes = riffChunk("RIFF", Buffer.concat([Buffer.from("FEV "), list]));
    expect(inspectBank(bytes).banks).toHaveLength(1);
    bytes.writeUInt32LE(0xffffffff, 16);
    expect(() => inspectBank(bytes)).toThrow(MediaFormatError);
  });
  it.each([8, 12, 16, 20, 60])("rejects oversized FSB5 counts and extents at %i", (offset) => {
    const bytes = fsbFixture();
    bytes.writeUInt32LE(0xffffffff, offset);
    expect(() => inspectBank(bytes)).toThrow(MediaFormatError);
  });
  it("rejects sample name offsets outside string storage and unterminated names", () => {
    const bytes = fsbFixture();
    bytes.writeUInt32LE(0, 76);
    expect(() => inspectBank(bytes)).toThrow("name offset");
    const missing = fsbFixture(["one"]);
    missing[60 + 8 + 4 + 3] = 1;
    expect(() => inspectBank(missing)).toThrow("sample name");
  });
  it("reads FSB metadata extensions and rejects truncated extension lengths", () => {
    const basic = fsbFixture(["one"]),
      bytes = Buffer.concat([basic.subarray(0, 68), Buffer.alloc(8), basic.subarray(68)]);
    bytes.writeUInt32LE(16, 12);
    bytes[60] |= 1;
    bytes.writeUInt32LE((2 << 25) | (4 << 1), 68);
    bytes.writeUInt32LE(22050, 72);
    expect(inspectBank(bytes).banks[0].samples[0].sampleRate).toBe(22050);
    bytes.writeUInt32LE((2 << 25) | (100 << 1), 68);
    expect(() => inspectBank(bytes)).toThrow(MediaFormatError);
  });
  it("reads Unicode sfnt family names and both outline signatures", () => {
    const bytes = fontFixture();
    expect(inspectFont(bytes)).toMatchObject({
      kind: "truetype",
      family: "Test Font",
      tables: [{ tag: "name", offset: 28 }],
    });
    bytes.write("OTTO");
    expect(inspectFont(bytes).kind).toBe("opentype");
  });
  it.each([20, 24])("rejects out-of-bounds sfnt table fields at %i", (offset) => {
    const bytes = fontFixture();
    bytes.writeUInt32BE(0xffffffff, offset);
    expect(() => inspectFont(bytes)).toThrow(MediaFormatError);
  });
  it("rejects invalid sfnt string references", () => {
    const bytes = fontFixture();
    bytes.writeUInt16BE(0xffff, 44);
    expect(() => inspectFont(bytes)).toThrow(MediaFormatError);
  });
  it.each([
    ["bank", fsbFixture(), inspectBank],
    ["video", binkFixture(), inspectBink],
    ["font", fontFixture(), inspectFont],
  ] as const)("rejects every truncated %s fixture", (_kind, bytes, inspect) => {
    for (let length = 0; length < bytes.length; length++)
      expect(() => inspect(bytes.subarray(0, length))).toThrow();
  });
  it("handles views with nonzero byteOffset", () => {
    const bytes = Buffer.concat([Buffer.alloc(19), fontFixture()]);
    expect(inspectFont(bytes.subarray(19)).family).toBe("Test Font");
  });
});
