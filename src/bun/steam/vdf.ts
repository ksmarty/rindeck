// Binary VDF — the typed tree Valve uses for shortcuts.vdf, Steam's list of
// non-Steam games. Only the types that file actually carries are handled:
// nested maps, strings and int32. An unknown tag throws instead of guessing,
// because a mis-parsed shortcuts.vdf can drop every shortcut a user has.
export type VdfScalar = string | number;
export type VdfNode = { [key: string]: VdfScalar | VdfNode };

const TYPE_MAP = 0x00;
const TYPE_STRING = 0x01;
const TYPE_INT32 = 0x02;
const TYPE_FLOAT32 = 0x03;
const TYPE_END = 0x08;

export class VdfError extends Error {}

class Reader {
  private pos = 0;
  constructor(private readonly buf: Uint8Array) {}

  get offset(): number {
    return this.pos;
  }

  byte(): number {
    if (this.pos >= this.buf.length) throw new VdfError(`unexpected end of file at ${this.pos}`);
    return this.buf[this.pos++]!;
  }

  cstring(): string {
    const start = this.pos;
    while (this.pos < this.buf.length && this.buf[this.pos] !== 0) this.pos += 1;
    if (this.pos >= this.buf.length) throw new VdfError(`unterminated string at ${start}`);
    const slice = this.buf.subarray(start, this.pos);
    this.pos += 1;
    return new TextDecoder('utf-8').decode(slice);
  }

  int32(): number {
    if (this.pos + 4 > this.buf.length) throw new VdfError(`truncated int32 at ${this.pos}`);
    const view = new DataView(this.buf.buffer, this.buf.byteOffset + this.pos, 4);
    const value = view.getInt32(0, true);
    this.pos += 4;
    return value;
  }

  float32(): number {
    if (this.pos + 4 > this.buf.length) throw new VdfError(`truncated float32 at ${this.pos}`);
    const view = new DataView(this.buf.buffer, this.buf.byteOffset + this.pos, 4);
    const value = view.getFloat32(0, true);
    this.pos += 4;
    return value;
  }
}

function parseMap(reader: Reader): VdfNode {
  const node: VdfNode = {};
  for (;;) {
    const type = reader.byte();
    if (type === TYPE_END) return node;
    const key = reader.cstring();
    if (type === TYPE_MAP) node[key] = parseMap(reader);
    else if (type === TYPE_STRING) node[key] = reader.cstring();
    else if (type === TYPE_INT32) node[key] = reader.int32();
    else if (type === TYPE_FLOAT32) node[key] = reader.float32();
    else throw new VdfError(`unsupported VDF type 0x${type.toString(16)} for key "${key}"`);
  }
}

/** Parses a whole shortcuts.vdf buffer into a tree rooted at its map. */
export function decodeVdf(buf: Uint8Array): VdfNode {
  const reader = new Reader(buf);
  const type = reader.byte();
  if (type !== TYPE_MAP) throw new VdfError(`expected a root map, found type 0x${type.toString(16)}`);
  const rootKey = reader.cstring();
  if (rootKey !== 'shortcuts') throw new VdfError(`unexpected root key "${rootKey}"`);
  return parseMap(reader);
}

class Writer {
  private readonly parts: number[] = [];
  private readonly encoder = new TextEncoder();

  byte(value: number): void {
    this.parts.push(value & 0xff);
  }

  cstring(value: string): void {
    for (const byte of this.encoder.encode(value)) this.parts.push(byte);
    this.parts.push(0);
  }

  int32(value: number): void {
    const buffer = new ArrayBuffer(4);
    new DataView(buffer).setInt32(0, value | 0, true);
    for (const byte of new Uint8Array(buffer)) this.parts.push(byte);
  }

  float32(value: number): void {
    const buffer = new ArrayBuffer(4);
    new DataView(buffer).setFloat32(0, value, true);
    for (const byte of new Uint8Array(buffer)) this.parts.push(byte);
  }

  take(): Uint8Array {
    return Uint8Array.from(this.parts);
  }
}

function writeMap(writer: Writer, node: VdfNode): void {
  for (const [key, value] of Object.entries(node)) {
    if (typeof value === 'number') {
      writer.byte(Number.isInteger(value) ? TYPE_INT32 : TYPE_FLOAT32);
      writer.cstring(key);
      if (Number.isInteger(value)) writer.int32(value);
      else writer.float32(value);
    } else if (typeof value === 'string') {
      writer.byte(TYPE_STRING);
      writer.cstring(key);
      writer.cstring(value);
    } else {
      writer.byte(TYPE_MAP);
      writer.cstring(key);
      writeMap(writer, value);
      writer.byte(TYPE_END);
    }
  }
}

/**
 * Serialises a tree back to shortcuts.vdf bytes. `entries` is the map that
 * decodeVdf returns — the content of "shortcuts", not a wrapper around it.
 * Valve's own writer appends two end markers after the root; the second one
 * closes the implied outer map and is what Steam scans for, so it is reproduced
 * here.
 */
export function encodeVdf(entries: VdfNode): Uint8Array {
  const writer = new Writer();
  writer.byte(TYPE_MAP);
  writer.cstring('shortcuts');
  writeMap(writer, entries);
  writer.byte(TYPE_END);
  writer.byte(TYPE_END);
  return writer.take();
}
