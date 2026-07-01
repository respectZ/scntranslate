import {
  readUint32LE,
  writeUint32LE,
  convertSizeCode,
  chooseSizeCode,
  readCString,
  detectPackgetStatus,
} from "./binary.js";
import { extractMDF, compressMDF } from "./mdf.js";
import { PackgetStatus } from "./types.js";
import type { PSBHeader, OffsetSizeCode } from "./types.js";

const encoder = new TextEncoder();

/** Return type for extractStrings. */
export interface ExtractResult {
  strings: string[];
  header: PSBHeader;
  meta: {
    isMDF: boolean;
    originalPsbBytes: Uint8Array;
    offsetSizeCode: OffsetSizeCode;
    offsetEntrySizeCode: OffsetSizeCode;
    strCount: number;
  };
}

// ── helpers ──────────────────────────────────────────────────────────

/** Read a little-endian unsigned integer of variable byte width. */
function readVariableInt(
  buf: Uint8Array,
  offset: number,
  byteCount: number,
): number {
  let result = 0;
  for (let i = 0; i < byteCount; i++) {
    result |= buf[offset + i]! << (8 * i);
  }
  return result >>> 0;
}

/** Write a little-endian unsigned integer of variable byte width. */
function writeVariableInt(
  buf: Uint8Array,
  offset: number,
  value: number,
  byteCount: number,
): void {
  for (let i = 0; i < byteCount; i++) {
    buf[offset + i] = (value >>> (8 * i)) & 0xff;
  }
}

// ── extractStrings ───────────────────────────────────────────────────

export function extractStrings(fileBytes: Uint8Array): ExtractResult {
  const status = detectPackgetStatus(fileBytes);
  let psbBytes: Uint8Array;
  let isMDF = false;

  if (status === PackgetStatus.MDF) {
    psbBytes = extractMDF(fileBytes);
    isMDF = true;
  } else if (status === PackgetStatus.PSB) {
    psbBytes = fileBytes;
  } else {
    throw new Error(
      "Unrecognized file format: expected mdf or PSB signature",
    );
  }

  // Parse PSB header (40 bytes, 10 × uint32 LE)
  const header: PSBHeader = {
    signature: readUint32LE(psbBytes, 0x00),
    version: readUint32LE(psbBytes, 0x04),
    unk1: readUint32LE(psbBytes, 0x08),
    unk2: readUint32LE(psbBytes, 0x0c),
    strOffPos: readUint32LE(psbBytes, 0x10),
    strDataPos: readUint32LE(psbBytes, 0x14),
    resOffPos: readUint32LE(psbBytes, 0x18),
    resLenPos: readUint32LE(psbBytes, 0x1c),
    resDataPos: readUint32LE(psbBytes, 0x20),
    resIndexTree: readUint32LE(psbBytes, 0x24),
  };

  // Read string count from offset table
  const countCode = psbBytes[header.strOffPos] as OffsetSizeCode;
  const countSize = convertSizeCode(countCode);
  const strCount = readVariableInt(
    psbBytes,
    header.strOffPos + 1,
    countSize,
  );

  // Read offset entry size
  const offsetEntrySizeCode = psbBytes[
    header.strOffPos + 1 + countSize
  ] as OffsetSizeCode;
  const entrySize = convertSizeCode(offsetEntrySizeCode);

  // Read all string offsets
  const offsets: number[] = [];
  const offTableStart = header.strOffPos + 2 + countSize;
  for (let i = 0; i < strCount; i++) {
    offsets.push(
      readVariableInt(psbBytes, offTableStart + i * entrySize, entrySize),
    );
  }

  // Read strings
  const strings: string[] = [];
  for (const off of offsets) {
    strings.push(readCString(psbBytes, header.strDataPos + off));
  }

  return {
    strings,
    header,
    meta: {
      isMDF,
      originalPsbBytes: psbBytes,
      offsetSizeCode: countCode,
      offsetEntrySizeCode,
      strCount,
    },
  };
}

// ── serializeStrings ─────────────────────────────────────────────────

export function serializeStrings(
  original: ExtractResult,
  newStrings: string[],
): Uint8Array {
  // Assert count
  if (newStrings.length !== original.meta.strCount) {
    throw new Error(
      `String count mismatch: expected ${original.meta.strCount}, got ${newStrings.length}`,
    );
  }

  const { meta, header } = original;
  const psb = meta.originalPsbBytes;
  const N = meta.strCount;

  // ── 1. Build string data block ─────────────────────────────────
  const strDataParts: Uint8Array[] = [];
  const newOffsets: number[] = [];
  let cursor = 0;

  for (const s of newStrings) {
    newOffsets.push(cursor);
    const encoded = encoder.encode(s);
    const chunk = new Uint8Array(encoded.length + 1);
    chunk.set(encoded, 0);
    chunk[encoded.length] = 0x00; // null terminator
    strDataParts.push(chunk);
    cursor += chunk.length;
  }

  // Concatenate all string data
  const stringData = concatUint8Arrays(strDataParts);

  // ── 2. Build offset table ─────────────────────────────────────
  const lastOffset = newOffsets[newOffsets.length - 1]!;
  const newEntrySizeCode = chooseSizeCode(lastOffset);
  const newEntrySize = convertSizeCode(newEntrySizeCode);

  const countSize = convertSizeCode(meta.offsetSizeCode);
  const offsetTable = new Uint8Array(
    1 + countSize + 1 + N * newEntrySize,
  );

  // count code
  offsetTable[0] = meta.offsetSizeCode;
  // count value
  writeVariableInt(offsetTable, 1, N, countSize);
  // entry size code
  offsetTable[1 + countSize] = newEntrySizeCode;
  // entry offsets
  const offEntryStart = 1 + countSize + 1;
  for (let i = 0; i < N; i++) {
    writeVariableInt(
      offsetTable,
      offEntryStart + i * newEntrySize,
      newOffsets[i]!,
      newEntrySize,
    );
  }

  // ── 3. Compute splice region ──────────────────────────────────
  // Old string data end: find the furthest byte occupied by old strings
  const oldDataEnd = computeOldStringDataEnd(original);

  const oldStart = header.strOffPos;
  const oldEnd = oldDataEnd;

  const oldDataLen = oldEnd - oldStart;
  const newData = concatUint8Arrays([offsetTable, stringData]);
  const newDataLen = newData.length;
  const delta = newDataLen - oldDataLen;

  // ── 4. Allocate new buffer ────────────────────────────────────
  const newBuf = new Uint8Array(psb.length + delta);

  // Copy [0 .. oldStart)
  newBuf.set(psb.subarray(0, oldStart), 0);

  // Write new offset table + string data
  newBuf.set(newData, oldStart);

  // Copy remaining bytes after oldEnd
  if (oldEnd < psb.length) {
    newBuf.set(
      psb.subarray(oldEnd),
      oldStart + newDataLen,
    );
  }

  // ── 5. Adjust header fields ───────────────────────────────────
  const updated: PSBHeader = { ...header };

  updated.strDataPos = header.strOffPos + offsetTable.length;

  // Adjust res* fields if they point past the old splice region
  const adjust = (val: number): number =>
    val > oldEnd ? val + delta : val;

  updated.resOffPos = adjust(header.resOffPos);
  updated.resLenPos = adjust(header.resLenPos);
  updated.resDataPos = adjust(header.resDataPos);
  updated.resIndexTree = adjust(header.resIndexTree);

  // ── 6. Write updated header (40 bytes) ────────────────────────
  writeUint32LE(newBuf, updated.signature, 0x00);
  writeUint32LE(newBuf, updated.version, 0x04);
  writeUint32LE(newBuf, updated.unk1, 0x08);
  writeUint32LE(newBuf, updated.unk2, 0x0c);
  writeUint32LE(newBuf, updated.strOffPos, 0x10);
  writeUint32LE(newBuf, updated.strDataPos, 0x14);
  writeUint32LE(newBuf, updated.resOffPos, 0x18);
  writeUint32LE(newBuf, updated.resLenPos, 0x1c);
  writeUint32LE(newBuf, updated.resDataPos, 0x20);
  writeUint32LE(newBuf, updated.resIndexTree, 0x24);

  // ── 7. MDF wrapping ───────────────────────────────────────────
  if (meta.isMDF) {
    return compressMDF(newBuf);
  }
  return newBuf;
}

// ── internal helpers ──────────────────────────────────────────────────

function concatUint8Arrays(arrays: Uint8Array[]): Uint8Array {
  const total = arrays.reduce((sum, a) => sum + a.length, 0);
  const result = new Uint8Array(total);
  let pos = 0;
  for (const a of arrays) {
    result.set(a, pos);
    pos += a.length;
  }
  return result;
}

function computeOldStringDataEnd(extracted: ExtractResult): number {
  const { header, meta } = extracted;
  const psb = meta.originalPsbBytes;
  const countSize = convertSizeCode(meta.offsetSizeCode);
  const entrySize = convertSizeCode(meta.offsetEntrySizeCode);
  const offTableStart = header.strOffPos + 2 + countSize;

  let maxEnd = header.strDataPos;

  for (let i = 0; i < meta.strCount; i++) {
    const off = readVariableInt(
      psb,
      offTableStart + i * entrySize,
      entrySize,
    );
    const start = header.strDataPos + off;
    let end = start;
    while (end < psb.length && psb[end] !== 0x00) {
      end++;
    }
    const strEnd = end + 1; // include null terminator
    if (strEnd > maxEnd) {
      maxEnd = strEnd;
    }
  }

  return maxEnd;
}
