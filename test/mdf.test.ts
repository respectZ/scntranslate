import { describe, it, expect } from "vitest";
import { isMDF, extractMDF, compressMDF } from "../src/psb/mdf.js";

/** Generate `size` bytes of pseudo-random data (seeded for reproducibility). */
function randomBytes(size: number): Uint8Array {
  const buf = new Uint8Array(size);
  // simple LCG for deterministic "random" data
  let seed = 42;
  for (let i = 0; i < size; i++) {
    seed = (seed * 1664525 + 1013904223) & 0xffffffff;
    buf[i] = (seed >>> 24) & 0xff;
  }
  return buf;
}

describe("mdf", () => {
  describe("isMDF", () => {
    it("returns true for MDF header bytes [0x6D,0x64,0x66]", () => {
      // Bytes: m=0x6D, d=0x64, f=0x66, null=0x00, plus any 4 bytes for length
      const mdf = new Uint8Array([0x6d, 0x64, 0x66, 0x00, 0x00, 0x00, 0x00, 0x00]);
      expect(isMDF(mdf)).toBe(true);
    });

    it("returns false for PSB header bytes (starts with 'PSB')", () => {
      const psb = new Uint8Array([0x50, 0x53, 0x42, 0x00]); // "PSB\0"
      expect(isMDF(psb)).toBe(false);
    });

    it("returns false for random bytes not starting with 'mdf'", () => {
      const rand = randomBytes(16);
      expect(isMDF(rand)).toBe(false);
    });

    it("returns false for buffer shorter than 3 bytes", () => {
      const short = new Uint8Array([0x6d, 0x64]); // "md" only
      expect(isMDF(short)).toBe(false);
    });
  });

  describe("round-trip", () => {
    it("compressMDF then extractMDF returns original bytes (1KB random)", () => {
      const original = randomBytes(1024);
      const compressed = compressMDF(original);
      const decompressed = extractMDF(compressed);
      expect(decompressed).toEqual(original);
    });

    it("round-trips empty Uint8Array", () => {
      const empty = new Uint8Array(0);
      const compressed = compressMDF(empty);
      const decompressed = extractMDF(compressed);
      expect(decompressed).toEqual(empty);
      expect(decompressed.length).toBe(0);
    });

    it("round-trips single byte", () => {
      const single = new Uint8Array([0x42]);
      const compressed = compressMDF(single);
      const decompressed = extractMDF(compressed);
      expect(decompressed).toEqual(single);
    });
  });

  describe("extractMDF error handling", () => {
    it("throws when declared length does not match actual decompressed length", () => {
      const original = randomBytes(256);
      const compressed = compressMDF(original);

      // Corrupt the declared length field (bytes 4-7):
      // write a wrong length (original.length + 100)
      const wrongLength = original.length + 100;
      const corrupted = new Uint8Array(compressed);
      const dv = new DataView(corrupted.buffer, corrupted.byteOffset, corrupted.byteLength);
      dv.setUint32(4, wrongLength, true); // little-endian

      expect(() => extractMDF(corrupted)).toThrow(/length/i);
    });

    it("throws when input is too short (missing header)", () => {
      const tooShort = new Uint8Array(4); // only 4 bytes, no room for header
      expect(() => extractMDF(tooShort)).toThrow();
    });
  });
});
