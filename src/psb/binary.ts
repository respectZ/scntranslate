import { PackgetStatus } from "./types.js";
import type { OffsetSizeCode } from "./types.js";

const decoder = new TextDecoder("utf-8");
const encoder = new TextEncoder();

export function readUint32LE(buf: Uint8Array, offset: number): number {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  return view.getUint32(offset, true);
}

export function writeUint32LE(
  buf: Uint8Array,
  value: number,
  offset: number,
): void {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  view.setUint32(offset, value, true);
}

const SIZE_CODE_MAP: Record<number, number> = {
  0x0d: 1,
  0x0e: 2,
  0x0f: 3,
  0x10: 4,
};

export function convertSizeCode(code: number): number {
  const size = SIZE_CODE_MAP[code];
  if (size === undefined) {
    throw new Error("Unknown offset size code: 0x" + code.toString(16));
  }
  return size;
}

export function chooseSizeCode(maxValue: number): OffsetSizeCode {
  if (maxValue < 256) return 0x0d;
  if (maxValue < 65536) return 0x0e;
  if (maxValue < 16777216) return 0x0f;
  return 0x10;
}

export function readCString(buf: Uint8Array, offset: number): string {
  let end = offset;
  while (end < buf.length) {
    if (buf[end] === 0x00) break;
    end++;
  }
  if (end >= buf.length || buf[end] !== 0x00) {
    throw new Error(
      "Null terminator not found in C-string starting at offset " + offset,
    );
  }
  return decoder.decode(buf.subarray(offset, end));
}

export function writeCString(
  buf: Uint8Array,
  offset: number,
  str: string,
): number {
  const encoded = encoder.encode(str);
  buf.set(encoded, offset);
  const nullPos = offset + encoded.length;
  buf[nullPos] = 0x00;
  return nullPos + 1;
}

export function detectPackgetStatus(buf: Uint8Array): PackgetStatus {
  if (buf.length < 3) return PackgetStatus.Invalid;

  // Check first 3 bytes; 4th byte may vary
  if (buf[0] === 0x6d && buf[1] === 0x64 && buf[2] === 0x66) {
    return PackgetStatus.MDF;
  }
  if (buf[0] === 0x50 && buf[1] === 0x53 && buf[2] === 0x42) {
    return PackgetStatus.PSB;
  }
  return PackgetStatus.Invalid;
}
