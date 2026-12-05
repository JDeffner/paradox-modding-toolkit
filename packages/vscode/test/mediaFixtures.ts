export function fsbFixture(names = ["sample one", "sample two"]): Buffer {
  const strings = names.map((name) => Buffer.from(`${name}\0`));
  const nameLength = names.length * 4 + strings.reduce((sum, b) => sum + b.length, 0);
  const headers = names.length * 8,
    data = names.length * 32;
  const bytes = Buffer.alloc(60 + headers + nameLength + data);
  bytes.write("FSB5");
  [1, names.length, headers, nameLength, data, 15].forEach((n, i) => bytes.writeUInt32LE(n, 4 + i * 4));
  let nameOffset = names.length * 4;
  names.forEach((_name, i) => {
    bytes.writeBigUInt64LE((48000n << 34n) | (BigInt(i) << 7n) | (1n << 5n) | (9n << 1n), 60 + i * 8);
    bytes.writeUInt32LE(nameOffset, 60 + headers + i * 4);
    strings[i].copy(bytes, 60 + headers + nameOffset);
    nameOffset += strings[i].length;
  });
  return bytes;
}
export function riffChunk(tag: string, payload: Buffer): Buffer {
  const result = Buffer.alloc(8 + payload.length + (payload.length & 1));
  result.write(tag);
  result.writeUInt32LE(payload.length, 4);
  payload.copy(result, 8);
  return result;
}
export function bankFixture(...fsbs: Buffer[]): Buffer {
  const payload = Buffer.concat([
    Buffer.from("FEV "),
    ...fsbs.map((b) => riffChunk("SND ", Buffer.concat([Buffer.alloc(28), b]))),
  ]);
  return riffChunk("RIFF", payload);
}
export function binkFixture(): Buffer {
  // Numeric header facts match the installed CK3 fail_toast video. Synthetic frames.
  const frames = 78,
    firstFrame = 48 + (frames + 1) * 4;
  const result = Buffer.alloc(firstFrame + frames * 2);
  result.write("KB2j");
  result.writeUInt32LE(result.length - 8, 4);
  result.writeUInt32LE(frames, 8);
  result.writeUInt32LE(2, 12);
  result.writeUInt32LE(frames, 16);
  result.writeUInt32LE(803, 20);
  result.writeUInt32LE(312, 24);
  result.writeUInt32LE(15, 28);
  result.writeUInt32LE(1, 32);
  for (let i = 0; i <= frames; i++) result.writeUInt32LE(firstFrame + i * 2, 48 + i * 4);
  return result;
}
export function fontFixture(): Buffer {
  const text = "Test Font",
    string = Buffer.alloc(text.length * 2);
  for (let i = 0; i < text.length; i++) string.writeUInt16BE(text.charCodeAt(i), i * 2);
  const table = Buffer.alloc(18 + string.length);
  table.writeUInt16BE(1, 2);
  table.writeUInt16BE(18, 4);
  [3, 1, 0x409, 1, string.length, 0].forEach((n, i) => table.writeUInt16BE(n, 6 + i * 2));
  string.copy(table, 18);
  const bytes = Buffer.alloc(28 + table.length);
  bytes.writeUInt32BE(0x10000);
  bytes.writeUInt16BE(1, 4);
  bytes.write("name", 12);
  bytes.writeUInt32BE(28, 20);
  bytes.writeUInt32BE(table.length, 24);
  table.copy(bytes, 28);
  return bytes;
}
export function wavFixture(): Buffer {
  const bytes = Buffer.alloc(48);
  bytes.write("RIFF");
  bytes.writeUInt32LE(40, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(48000, 24);
  bytes.writeUInt32LE(96000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(4, 40);
  return bytes;
}
