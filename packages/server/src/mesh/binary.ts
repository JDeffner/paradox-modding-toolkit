/** Shared bounded PDX binary records; format provenance is documented in index.ts. */
export class MeshDecodeError extends Error {
  constructor(
    message: string,
    public readonly offset: number
  ) {
    super(`${message} (byte ${offset})`);
    this.name = "MeshDecodeError";
  }
}

export interface Property {
  type: "i" | "f" | "s";
  count: number;
  offset: number;
  string?: string;
}

export interface Node {
  name: string;
  offset: number;
  properties: Map<string, Property>;
  children: Node[];
}

// Limits bound both binary copies and record metadata before allocation.
export const MAX_BYTES = 128 * 1024 * 1024;
const MAX_RECORDS = 100_000;
const MAX_DEPTH = 32;
export const MAX_STRING = 4096;

export class Reader {
  readonly view: DataView;
  position = 4;

  constructor(readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  fail(message: string, offset = this.position): never {
    throw new MeshDecodeError(message, offset);
  }

  require(length: number): void {
    if (length < 0 || length > this.bytes.length - this.position) this.fail("Truncated mesh record");
  }

  byte(): number {
    this.require(1);
    return this.bytes[this.position++];
  }

  int(): number {
    this.require(4);
    const value = this.view.getInt32(this.position, true);
    this.position += 4;
    return value;
  }

  text(length: number): string {
    if (length > MAX_STRING) this.fail("Mesh string exceeds the supported length");
    this.require(length);
    const end = this.position + length;
    let value = "";
    // Latin-1 bytes, as specified by the format reader, without TextDecoder differences.
    while (this.position < end) value += String.fromCharCode(this.bytes[this.position++]);
    return value.endsWith("\0") ? value.slice(0, -1) : value;
  }

  tree(): Node {
    const root: Node = { name: "File", offset: 0, properties: new Map(), children: [] };
    const stack = [root];
    let records = 0;
    while (this.position < this.bytes.length) {
      if (++records > MAX_RECORDS) this.fail("Mesh exceeds the supported record count");
      const offset = this.position;
      const token = this.byte();
      if (token === 91) {
        let depth = 1;
        while (this.bytes[this.position] === 91) {
          this.position++;
          if (++depth > MAX_DEPTH) this.fail("Mesh nesting exceeds the supported depth", offset);
        }
        if (depth > stack.length) this.fail("Mesh object skips a hierarchy level", offset);
        const start = this.position;
        while (this.bytes[this.position] !== 0) {
          this.require(1);
          if (this.position - start >= MAX_STRING) this.fail("Mesh object name is too long", start);
          this.position++;
        }
        const length = this.position - start;
        this.position = start;
        const name = this.text(length);
        this.position++;
        if (!name) this.fail("Empty mesh object name", start);
        const node: Node = { name, offset, properties: new Map(), children: [] };
        stack[depth - 1].children.push(node);
        stack.length = depth;
        stack.push(node);
      } else if (token === 33) {
        const name = this.text(this.byte());
        if (!name) this.fail("Empty mesh property name", offset);
        const type = String.fromCharCode(this.byte());
        const count = this.int();
        if (count < 0) this.fail("Negative mesh property count", offset);
        const property: Property = { type: "i", count, offset: this.position };
        if (type === "i" || type === "f") {
          property.type = type;
          this.require(count * 4);
          this.position += count * 4;
        } else if (type === "s") {
          if (count !== 1) this.fail("Unsupported mesh string array", offset);
          property.type = type;
          property.string = this.text(this.int());
        } else {
          this.fail(`Unsupported mesh property type '${type}'`, offset);
        }
        const node = stack[stack.length - 1];
        if (node.properties.has(name)) this.fail(`Duplicate mesh property '${name}'`, offset);
        node.properties.set(name, property);
      } else {
        this.fail(`Unexpected mesh record 0x${token.toString(16)}`, offset);
      }
    }
    return root;
  }

  numbers(node: Node, key: string, type: "i" | "f", required = false): Float32Array | Int32Array | undefined {
    const property = node.properties.get(key);
    if (!property) {
      if (required) this.fail(`Missing '${key}' in '${node.name}'`, node.offset);
      return undefined;
    }
    if (property.type !== type)
      this.fail(`Expected ${type === "f" ? "float" : "integer"} '${key}'`, property.offset);
    const result = type === "f" ? new Float32Array(property.count) : new Int32Array(property.count);
    for (let i = 0; i < result.length; i++) {
      const offset = property.offset + i * 4;
      const value = type === "f" ? this.view.getFloat32(offset, true) : this.view.getInt32(offset, true);
      if (!Number.isFinite(value)) this.fail(`Non-finite '${key}' in '${node.name}'`, offset);
      result[i] = value;
    }
    return result;
  }

  floats(node: Node, key: string, required = false): Float32Array | undefined {
    return this.numbers(node, key, "f", required) as Float32Array | undefined;
  }

  ints(node: Node, key: string, required = false): Int32Array | undefined {
    return this.numbers(node, key, "i", required) as Int32Array | undefined;
  }

  vector(node: Node, key: string, size: number): number[] | undefined {
    const property = node.properties.get(key);
    if (property && property.count !== size) this.fail(`'${key}' must have ${size} values`, property.offset);
    const values = this.floats(node, key);
    if (!values) return undefined;
    return Array.from(values);
  }

  scalar(node: Node, key: string, required = false): number | undefined {
    const property = node.properties.get(key);
    if (property && property.count !== 1) this.fail(`'${key}' must have one value`, property.offset);
    const values = this.ints(node, key, required);
    if (!values) return undefined;
    return values[0];
  }

  string(node: Node, key: string): string | undefined {
    const property = node.properties.get(key);
    if (!property) return undefined;
    if (property.type !== "s") this.fail(`Expected string '${key}'`, property.offset);
    return property.string;
  }
}

export function child(reader: Reader, node: Node, name: string): Node | undefined {
  const children = node.children.filter((entry) => entry.name === name);
  if (children.length > 1) reader.fail(`Duplicate '${name}' object`, children[1].offset);
  return children[0];
}
