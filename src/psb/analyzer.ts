import type { ExtractResult } from "./format.js";

// ── Little-endian multi-byte readers (self-contained, no binary.ts) ───

function readLE16(buf: Uint8Array, offset: number): number {
  return ((buf[offset + 1]! << 8) | buf[offset]!) >>> 0;
}

function readLE24(buf: Uint8Array, offset: number): number {
  return (
    ((buf[offset + 2]! << 16) | (buf[offset + 1]! << 8) | buf[offset]!) >>> 0
  );
}

// ── reorderToLogical ──────────────────────────────────────────────────

/**
 * Walk the bytecode at resIndexTree to recover the logical (narrative) order
 * of strings. Best-effort: if parsing fails, falls back to table order.
 */
export function reorderToLogical(extract: ExtractResult): {
  logical: string[];
  indexMap: number[];
} {
  const { header, meta, strings } = extract;
  const psbBytes = meta.originalPsbBytes;
  const resIndexTree = header.resIndexTree;

  // Determine bytecode region end
  const bytecodeEnd =
    header.resOffPos === 0
      ? psbBytes.length
      : Math.min(header.resOffPos, header.resDataPos);

  const indexMap: number[] = [];
  let pc = resIndexTree;
  let unknownCount = 0;

  while (pc < bytecodeEnd) {
    const opcode = psbBytes[pc]!;
    pc++;

    if (opcode === 0x15) {
      unknownCount = 0;
      if (pc >= bytecodeEnd) break;
      const id = psbBytes[pc]!;
      pc += 1;
      collectId(id);
    } else if (opcode === 0x16) {
      unknownCount = 0;
      if (pc + 1 >= bytecodeEnd) break;
      const id = readLE16(psbBytes, pc);
      pc += 2;
      collectId(id);
    } else if (opcode === 0x17) {
      unknownCount = 0;
      if (pc + 2 >= bytecodeEnd) break;
      const id = readLE24(psbBytes, pc);
      pc += 3;
      collectId(id);
    } else if (opcode === 0x18) {
      unknownCount = 0;
      if (pc + 3 >= bytecodeEnd) break;
      const id =
        ((psbBytes[pc + 3]! << 24) |
          (psbBytes[pc + 2]! << 16) |
          (psbBytes[pc + 1]! << 8) |
          psbBytes[pc]!) >>>
        0;
      pc += 4;
      collectId(id);
    } else {
      unknownCount++;
      if (unknownCount >= 5) break;
      // Continue: next byte treated as next opcode (best-effort)
    }
  }

  // ── Build logical array ──────────────────────────────────────────

  if (indexMap.length === 0) {
    // No string references found — fall back to table order
    return {
      logical: [...strings],
      indexMap: range(meta.strCount),
    };
  }

  const logical = indexMap.map((idx) => strings[idx]!);
  return { logical, indexMap };

  // ── Inline helper: validate and collect string ID ──────────────────
  function collectId(id: number): void {
    if (id >= 0 && id < meta.strCount) {
      indexMap.push(id);
    } else {
      console.warn(
        `PSB bytecode string ID ${id} is out of range [0, ${meta.strCount}) — skipped`,
      );
    }
  }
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
