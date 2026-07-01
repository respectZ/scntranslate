import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "fs";
import { resolve } from "path";
import { extractStrings } from "../src/psb/format.js";
import { reorderToLogical, applyLogicalOrder } from "../src/psb/analyzer.js";
import type { ExtractResult } from "../src/psb/format.js";
import type { PSBHeader } from "../src/psb/types.js";
import type { OffsetSizeCode } from "../src/psb/types.js";

const FIXTURES_DIR = resolve(import.meta.dirname!, "fixtures");

function loadFixture(name: string): Uint8Array {
  const buf = readFileSync(resolve(FIXTURES_DIR, name));
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

// ── Helpers for building synthetic ExtractResult ──────────────────────

/** Write a uint32 little-endian into a Uint8Array at the given offset. */
function writeU32LE(buf: Uint8Array, offset: number, value: number): void {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  view.setUint32(offset, value, true);
}

/**
 * Build a minimal ExtractResult with embedded bytecode.
 * The PSB buffer contains a fake header + bytecode starting at resIndexTree.
 * resOffPos is set just past the bytecode to define the bytecode region end.
 */
function buildTestExtract(
  strings: string[],
  bytecode: Uint8Array,
  resIndexTree: number = 0x28,
): ExtractResult {
  const headerSize = 0x28; // 40 bytes
  const resOffPos = resIndexTree + bytecode.length;
  const resDataPos = resOffPos + 16; // arbitrary padding past bytecode
  const totalSize = resDataPos; // buffer ends at resDataPos

  const buf = new Uint8Array(totalSize);

  const header: PSBHeader = {
    signature: 0x50534200, // "PSB\0"
    version: 3,
    unk1: 0,
    unk2: 0,
    strOffPos: resOffPos,   // bytecode region ends at strOffPos (C# convention)
    strDataPos: resOffPos,
    resOffPos,
    resLenPos: resOffPos + 8,
    resDataPos,
    resIndexTree,
  };

  writeU32LE(buf, 0x00, header.signature);
  writeU32LE(buf, 0x04, header.version);
  writeU32LE(buf, 0x08, header.unk1);
  writeU32LE(buf, 0x0c, header.unk2);
  writeU32LE(buf, 0x10, header.strOffPos);
  writeU32LE(buf, 0x14, header.strDataPos);
  writeU32LE(buf, 0x18, header.resOffPos);
  writeU32LE(buf, 0x1c, header.resLenPos);
  writeU32LE(buf, 0x20, header.resDataPos);
  writeU32LE(buf, 0x24, header.resIndexTree);

  // Embed bytecode at resIndexTree
  buf.set(bytecode, resIndexTree);

  return {
    strings,
    header,
    meta: {
      isMDF: false,
      originalPsbBytes: buf,
      offsetSizeCode: 0x0d as OffsetSizeCode,
      offsetEntrySizeCode: 0x0d as OffsetSizeCode,
      strCount: strings.length,
    },
  };
}

// ── Tests ─────────────────────────────────────────────────────────────

describe("analyzer (reorderToLogical + applyLogicalOrder)", () => {
  // ── Synthetic bytecode: opcode 0x16 with 2-byte LE IDs ──────────
  it("reorderToLogical: synthetic 0x16 bytecode → logical order", () => {
    // bytecode: [0x16, 0x02, 0x00, 0x16, 0x00, 0x00, 0x16, 0x01, 0x00]
    // → IDs: 2, 0, 1
    const bytecode = new Uint8Array([
      0x16, 0x02, 0x00, // opcode + LE16: 2
      0x16, 0x00, 0x00, // opcode + LE16: 0
      0x16, 0x01, 0x00, // opcode + LE16: 1
    ]);
    const extract = buildTestExtract(["A", "B", "C"], bytecode);

    const { logical, indexMap } = reorderToLogical(extract);

    expect(logical).toEqual(["C", "A", "B"]);
    expect(indexMap).toEqual([2, 0, 1]);
  });

  // ── Inverse round-trip ──────────────────────────────────────────
  it("applyLogicalOrder: inverse round-trip matches table order", () => {
    const bytecode = new Uint8Array([
      0x16, 0x02, 0x00,
      0x16, 0x00, 0x00,
      0x16, 0x01, 0x00,
    ]);
    const extract = buildTestExtract(["A", "B", "C"], bytecode);
    const { logical, indexMap } = reorderToLogical(extract);

    const tableOrder = applyLogicalOrder(extract, logical);

    // Round-trip: applyLogicalOrder(reorderToLogical().logical) should
    // produce the same strings as original table order
    expect(tableOrder).toEqual(["A", "B", "C"]);

    // Also verify indexMap-based reconstruction
    const reconstructed: string[] = new Array(3);
    for (let i = 0; i < 3; i++) {
      reconstructed[indexMap[i]!] = logical[i]!;
    }
    expect(reconstructed).toEqual(["A", "B", "C"]);
  });

  // ── Real fixture: reorder produces correct count ────────────────
  it("reorderToLogical on real fixture returns logical.length === strCount", () => {
    const bytes = loadFixture("extra_01.txt.scn");
    const extract = extractStrings(bytes);

    const { logical, indexMap } = reorderToLogical(extract);

    expect(logical.length).toBe(extract.meta.strCount);
    expect(indexMap.length).toBe(extract.meta.strCount);
    // Each table index should appear exactly once (all IDs in range)
    const sorted = [...indexMap].sort((a, b) => a - b);
    for (let i = 0; i < extract.meta.strCount; i++) {
      expect(sorted[i]).toBe(i);
    }
  });

  // ── Real fixture: round-trip via applyLogicalOrder ──────────────
  it("applyLogicalOrder on real fixture round-trips unchanged", () => {
    const bytes = loadFixture("extra_01.txt.scn");
    const extract = extractStrings(bytes);
    const originalStrings = [...extract.strings];

    const { logical } = reorderToLogical(extract);
    const tableOrder = applyLogicalOrder(extract, logical);

    expect(tableOrder).toEqual(originalStrings);
  });

  // ── Out-of-range ID ─────────────────────────────────────────────
  it("reorderToLogical skips out-of-range ID (warns, no throw)", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    // bytecode: opcode 0x16 with ID 99 (out of range for 3 strings),
    // then valid IDs 2, 1 — total 3 refs but one skipped
    const bytecode = new Uint8Array([
      0x16, 99, 0x00, // opcode + LE16: 99 (out of range)
      0x16, 0x02, 0x00, // ID 2 → "C"
      0x16, 0x01, 0x00, // ID 1 → "B"
    ]);
    const extract = buildTestExtract(["A", "B", "C"], bytecode);

    const { logical, indexMap } = reorderToLogical(extract);

    // Only 2 valid references (99 was skipped); ID 0 appended (unreferenced)
    expect(logical.length).toBe(3);
    expect(indexMap).toEqual([2, 1, 0]);
    expect(logical).toEqual(["C", "B", "A"]);

    // Warning was emitted
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("out of range"),
    );

    warnSpy.mockRestore();
  });

  // ── Empty bytecode region ───────────────────────────────────────
  it("reorderToLogical: empty bytecode region → fallback to table order", () => {
    // resIndexTree == resOffPos → no bytecode space
    const bytecode = new Uint8Array(0);
    const extract = buildTestExtract(
      ["One", "Two", "Three"],
      bytecode,
      0x28, // resIndexTree
    );
    // Override resOffPos to equal resIndexTree (no bytecode region)
    writeU32LE(extract.meta.originalPsbBytes, 0x18, 0x28);

    const { logical, indexMap } = reorderToLogical(extract);

    // Should fall back to table order
    expect(logical).toEqual(["One", "Two", "Three"]);
    expect(indexMap).toEqual([0, 1, 2]);
  });

  // ── Opcode 0x15: 1-byte ID ──────────────────────────────────────
  it("reorderToLogical: opcode 0x15 (1-byte ID)", () => {
    // 3 strings, IDs: 0, 2, 1
    const bytecode = new Uint8Array([
      0x15, 0x00, // ID 0
      0x15, 0x02, // ID 2
      0x15, 0x01, // ID 1
    ]);
    const extract = buildTestExtract(["X", "Y", "Z"], bytecode);

    const { logical, indexMap } = reorderToLogical(extract);

    expect(logical).toEqual(["X", "Z", "Y"]);
    expect(indexMap).toEqual([0, 2, 1]);
  });

  // ── Opcode 0x17: 3-byte LE ID ───────────────────────────────────
  it("reorderToLogical: opcode 0x17 (3-byte LE ID)", () => {
    // 4 strings, IDs: 3, 0, 2
    const bytecode = new Uint8Array([
      0x17, 0x03, 0x00, 0x00, // ID 3
      0x17, 0x00, 0x00, 0x00, // ID 0
      0x17, 0x02, 0x00, 0x00, // ID 2
    ]);
    const extract = buildTestExtract(["a", "b", "c", "d"], bytecode);

    const { logical, indexMap } = reorderToLogical(extract);

    expect(logical).toEqual(["d", "a", "c", "b"]);
    expect(indexMap).toEqual([3, 0, 2, 1]);
  });

  // ── Opcode 0x18: 4-byte LE ID ───────────────────────────────────
  it("reorderToLogical: opcode 0x18 (4-byte LE ID)", () => {
    // 3 strings, IDs: 1, 0, 2
    const bytecode = new Uint8Array([
      0x18, 0x01, 0x00, 0x00, 0x00, // ID 1
      0x18, 0x00, 0x00, 0x00, 0x00, // ID 0
      0x18, 0x02, 0x00, 0x00, 0x00, // ID 2
    ]);
    const extract = buildTestExtract(["P", "Q", "R"], bytecode);

    const { logical, indexMap } = reorderToLogical(extract);

    expect(logical).toEqual(["Q", "P", "R"]);
    expect(indexMap).toEqual([1, 0, 2]);
  });

  // ── Mixed opcodes ───────────────────────────────────────────────
  it("reorderToLogical: mixed opcodes 0x15/0x16/0x17/0x18", () => {
    // 5 strings, use all four opcode types
    const bytecode = new Uint8Array([
      0x15, 0x04,              // 1-byte: ID 4
      0x16, 0x02, 0x00,        // 2-byte: ID 2
      0x17, 0x01, 0x00, 0x00,  // 3-byte: ID 1
      0x18, 0x03, 0x00, 0x00, 0x00, // 4-byte: ID 3
    ]);
    const extract = buildTestExtract(
      ["zero", "one", "two", "three", "four"],
      bytecode,
    );

    const { logical, indexMap } = reorderToLogical(extract);

    expect(indexMap).toEqual([4, 2, 1, 3, 0]);
    expect(logical).toEqual(["four", "two", "one", "three", "zero"]);
  });

  // ── Unknown opcode: each skipped by 1 byte (C# default) ────────
  it("reorderToLogical: unknown opcodes skip 1 byte each, never break", () => {
    // 5 unknown bytes → each skipped, then valid ID 1 found, ID 2 appended
    const bytecode = new Uint8Array([
      0x15, 0x00, // valid: ID 0
      // 5 unknown bytes (opcode 0xff = unknown in C# → skip 1 byte each)
      0xff, 0xff, 0xff, 0xff, 0xff,
      0x15, 0x01, // valid: ID 1 (reached after 5 byte-skips)
    ]);
    const extract = buildTestExtract(["A", "B", "C"], bytecode);

    const { logical, indexMap } = reorderToLogical(extract);

    // Both IDs 0 and 1 collected; ID 2 appended (unreferenced)
    expect(indexMap).toEqual([0, 1, 2]);
    expect(logical).toEqual(["A", "B", "C"]);
  });

  // ── Unknown opcodes: each skipped, no break threshold ───────────
  it("reorderToLogical: unknown opcodes skip 1 byte each, then recovers", () => {
    // 3 unknown bytes → each skipped, then valid ID 1 found, ID 2 appended
    const bytecode = new Uint8Array([
      0x15, 0x00, // valid: ID 0
      0xff, 0xff, 0xff, // 3 unknown (each skips 1 byte)
      0x15, 0x01, // valid: ID 1 (reached after byte-skips)
    ]);
    const extract = buildTestExtract(["A", "B", "C"], bytecode);

    const { logical, indexMap } = reorderToLogical(extract);

    // Both IDs collected (parser skips unknown bytes, never breaks);
    // ID 2 appended (unreferenced)
    expect(indexMap).toEqual([0, 1, 2]);
    expect(logical).toEqual(["A", "B", "C"]);
  });

  // ── Count mismatch in applyLogicalOrder throws ─────────────────
  it("applyLogicalOrder throws on count mismatch", () => {
    const extract = buildTestExtract(["A", "B", "C"], new Uint8Array(0));

    // Pass logical with fewer entries than strCount → should throw
    expect(() => applyLogicalOrder(extract, ["A", "B"])).toThrow(
      /mismatch/i,
    );

    // Also test with too many
    expect(() =>
      applyLogicalOrder(extract, ["A", "B", "C", "D"]),
    ).toThrow(/mismatch/i);
  });
});
