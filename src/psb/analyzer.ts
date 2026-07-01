import type { ExtractResult } from "./format.js";

// ── Little-endian multi-byte reader (self-contained) ────────────────

function readOffset(
  buf: Uint8Array,
  offset: number,
  length: number,
): number {
  let v = 0;
  for (let i = 0; i < length; i++) {
    v |= (buf[offset + i]! << (i * 8)) >>> 0;
  }
  return v >>> 0;
}

function readLE16(buf: Uint8Array, offset: number): number {
  return ((buf[offset + 1]! << 8) | buf[offset]!) >>> 0;
}

function readLE24(buf: Uint8Array, offset: number): number {
  return (
    ((buf[offset + 2]! << 16) | (buf[offset + 1]! << 8) | buf[offset]!) >>> 0
  );
}

// ── Core bytecode walker (ported from C# PSBAnalyzer.Analyze) ───────

interface AnalyzeResult {
  /** String IDs discovered while walking this block. */
  ids: number[];
  pc: number;
  /** Whether an embedded-resource reference was seen. (Unused but kept for parity.) */
  embeddedReferenced: boolean;
  /** Whether unknown opcodes were encountered. */
  warning: boolean;
}

/**
 * Walk one block of KiriKiriZ TJS2 bytecode, collecting string-reference IDs
 * in encounter order.  Recurses into child blocks for opcodes 0x20 / 0x21.
 *
 * Mirrors C# PSBAnalyzer.Analyze() lines 125–231.
 */
function analyze(
  psbBytes: Uint8Array,
  pcRef: { value: number },
): AnalyzeResult {
  let pc = pcRef.value;
  const opcode = psbBytes[pc]!;
  let embeddedReferenced = false;
  let warning = false;
  const ids: number[] = [];

  // ---- Opcode dispatch -----------------------------------------------

  // Strings (0x15–0x18) — the only opcodes that reference text strings
  if (opcode === 0x15) {
    ids.push(readOffset(psbBytes, pc + 1, 1));
    pc += 2;
  } else if (opcode === 0x16) {
    ids.push(readOffset(psbBytes, pc + 1, 2));
    pc += 3;
  } else if (opcode === 0x17) {
    ids.push(readOffset(psbBytes, pc + 1, 3));
    pc += 4;
  } else if (opcode === 0x18) {
    ids.push(readOffset(psbBytes, pc + 1, 4));
    pc += 5;
  }

  // Numbers (0x04–0x0C): payload size = opcode - 4 bytes
  else if (opcode >= 0x04 && opcode <= 0x0c) {
    pc += 1 + (opcode - 0x04);
  }

  // Single-byte fixed-size opcodes
  else if (opcode === 0x1d) {
    pc += 1;
  } else if (opcode === 0x1e) {
    pc += 5; // opcode + 4-byte payload
  } else if (opcode === 0x1f) {
    pc += 9; // opcode + 8-byte payload
  }

  // Constants (0x00–0x03): no operands
  else if (opcode <= 0x03) {
    pc += 1;
  }

  // Arrays (0x0D–0x14): two-level variable-length encoding
  else if (opcode >= 0x0d && opcode <= 0x14) {
    pc += 1; // skip opcode
    const countLen = opcode - 0x0c; // 1–8 bytes for the count field
    const count = readOffset(psbBytes, pc, countLen);
    pc += countLen;
    const elemLen = psbBytes[pc]! - 0x0c; // element-width byte, converted same way
    pc += 1;
    pc += elemLen * count; // skip all element values
  }

  // Block (0x20): recurse into child bytecode
  else if (opcode === 0x20) {
    pc += 1;
    const child = analyze(psbBytes, { value: pc });
    ids.push(...child.ids);
    pc = child.pc;
    if (child.embeddedReferenced) embeddedReferenced = true;
    if (child.warning) warning = true;
  }

  // Block-pair (0x21): recurse into two child blocks
  else if (opcode === 0x21) {
    pc += 1;
    const child1 = analyze(psbBytes, { value: pc });
    ids.push(...child1.ids);
    pc = child1.pc;
    const child2 = analyze(psbBytes, { value: pc });
    ids.push(...child2.ids);
    pc = child2.pc;
    if (child1.embeddedReferenced || child2.embeddedReferenced) embeddedReferenced = true;
    if (child1.warning || child2.warning) warning = true;
  }

  // Embedded-resource references (0x19–0x1C): payload size = opcode - 0x18
  else if (opcode >= 0x19 && opcode <= 0x1c) {
    embeddedReferenced = true;
    pc += 1 + (opcode - 0x18);
  }

  // Unknown opcode — best-effort skip 1 byte
  else {
    warning = true;
    pc += 1;
  }

  pcRef.value = pc;
  return { ids, pc, embeddedReferenced, warning };
}

// ── reorderToLogical ──────────────────────────────────────────────────

/**
 * Walk the bytecode at resIndexTree to recover the logical (narrative) order
 * of strings. Ported from C# PSBAnalyzer.Import() + Analyze().
 *
 * Returns strings in **Desort** order (bytecode-first-encounter order,
 * with unreferenced strings appended at the end), plus the @{link indexMap}
 * that maps logical position → raw table index.
 */
export function reorderToLogical(extract: ExtractResult): {
  logical: string[];
  indexMap: number[];
} {
  const { header, meta, strings } = extract;
  const psbBytes = meta.originalPsbBytes;
  const resIndexTree = header.resIndexTree;

  // Bytecode region: from resIndexTree to strOffPos (C#: ByteCodeLen = ReadOffset(0x10,4) - ByteCodeStart)
  const bytecodeEnd = header.strOffPos;

  const seen = new Set<number>();
  const calls: number[] = [];
  const pcRef = { value: resIndexTree };

  while (pcRef.value < bytecodeEnd) {
    let result: AnalyzeResult;
    try {
      result = analyze(psbBytes, pcRef);
    } catch {
      break;
    }

    for (const id of result.ids) {
      if (id < meta.strCount && !seen.has(id)) {
        seen.add(id);
        calls.push(id);
      } else if (id >= meta.strCount) {
        console.warn(
          `PSB bytecode string ID ${id} is out of range [0, ${meta.strCount}) — skipped`,
        );
      }
    }
  }

  // Append unreferenced string IDs (C# lines 82–84)
  for (let i = 0; i < meta.strCount; i++) {
    if (!seen.has(i)) {
      calls.push(i);
    }
  }

  // Build logical array and indexMap
  if (calls.length === 0) {
    return {
      logical: [...strings],
      indexMap: range(meta.strCount),
    };
  }

  const logical = calls.map((idx) => strings[idx]!);
  return { logical, indexMap: calls };
}

// ── applyLogicalOrder ─────────────────────────────────────────────────

/**
 * Given logicalStrings in narrative order (as returned by reorderToLogical),
 * reconstruct the table-order array for serializeStrings.
 *
 * Throws if the count mismatches or an indexMap value is out of range.
 */
export function applyLogicalOrder(
  extract: ExtractResult,
  logicalStrings: string[],
): string[] {
  const { meta } = extract;

  if (logicalStrings.length !== meta.strCount) {
    throw new Error(
      `String count mismatch: expected ${meta.strCount} strings, got ${logicalStrings.length}`,
    );
  }

  const { indexMap } = reorderToLogical(extract);

  if (indexMap.length !== meta.strCount) {
    throw new Error(
      `Index map length mismatch: expected ${meta.strCount}, got ${indexMap.length} — some bytecode IDs were out of range`,
    );
  }

  const tableOrder = new Array<string>(meta.strCount).fill("");

  for (let i = 0; i < meta.strCount; i++) {
    const targetIdx = indexMap[i]!;
    if (targetIdx >= meta.strCount || targetIdx < 0) {
      throw new Error(
        `Index map value ${targetIdx} at position ${i} is out of range [0, ${meta.strCount})`,
      );
    }
    tableOrder[targetIdx] = logicalStrings[i]!;
  }

  return tableOrder;
}

// ── Internal helpers ──────────────────────────────────────────────────

function range(n: number): number[] {
  const result = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    result[i] = i;
  }
  return result;
}
