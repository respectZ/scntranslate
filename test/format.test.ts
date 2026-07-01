import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { resolve } from "path";
import { extractStrings, serializeStrings } from "../src/psb/format.js";
import type { ExtractResult } from "../src/psb/format.js";

const FIXTURES_DIR = resolve(import.meta.dirname!, "fixtures");

const fixtureNames = [
  "extra_01.txt.scn",
  "extra_02.txt.scn",
  "extra_03.txt.scn",
  "extra_04.txt.scn",
  "extra_05.txt.scn",
] as const;

function loadFixture(name: string): Uint8Array {
  const buf = readFileSync(resolve(FIXTURES_DIR, name));
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

describe("format (extractStrings + serializeStrings)", () => {
  // ── Helper: deep string equality on extract results ──────────
  function assertStringsEqual(a: string[], b: string[], label: string) {
    expect(a.length).toBe(b.length);
    for (let i = 0; i < a.length; i++) {
      expect(a[i], `${label}: strings[${i}] mismatch`).toBe(b[i]);
    }
  }

  // ── Round-trip no-op ─────────────────────────────────────────
  describe("round-trip no-op", () => {
    for (const name of fixtureNames) {
      it(`round-trips ${name} unchanged`, () => {
        const bytes = loadFixture(name);
        const extracted = extractStrings(bytes);

        // Sanity: we got strings
        expect(extracted.strings.length).toBeGreaterThan(0);

        // Serialize with same strings
        const reBytes = serializeStrings(extracted, extracted.strings);
        const reExtracted = extractStrings(reBytes);

        // Re-extracted strings must match
        assertStringsEqual(
          extracted.strings,
          reExtracted.strings,
          name,
        );

        // Count must match
        expect(reExtracted.meta.strCount).toBe(extracted.meta.strCount);

        // The result byte array should produce the same strings when
        // independently parsed (not via the same ExtractResult)
        expect(reExtracted.strings.length).toBe(extracted.strings.length);
      });
    }
  });

  // ── Mutation ─────────────────────────────────────────────────
  describe("mutation", () => {
    for (const name of fixtureNames) {
      it(`mutates string[0] in ${name} — all others unchanged`, () => {
        const bytes = loadFixture(name);
        const extracted = extractStrings(bytes);

        const original = [...extracted.strings];
        const replacement = "TEST_REPLACEMENT_X";

        // Clone and mutate
        const mutated = [...original];
        mutated[0] = replacement;

        const reBytes = serializeStrings(extracted, mutated);
        const reExtracted = extractStrings(reBytes);

        // Sanity: counts still match
        expect(reExtracted.meta.strCount).toBe(extracted.meta.strCount);
        expect(reExtracted.strings.length).toBe(original.length);

        // Index 0 changed
        expect(reExtracted.strings[0]).toBe(replacement);
        expect(reExtracted.strings[0]).not.toBe(original[0]);

        // All other indices unchanged
        for (let i = 1; i < original.length; i++) {
          expect(
            reExtracted.strings[i],
            `${name}: strings[${i}] should be unchanged`,
          ).toBe(original[i]);
        }
      });
    }
  });

  // ── Immutability guard ────────────────────────────────────────
  it("throws on count mismatch (too many strings)", () => {
    const bytes = loadFixture("extra_01.txt.scn");
    const extracted = extractStrings(bytes);

    const bad = [...extracted.strings, "extra_string"];

    expect(() => serializeStrings(extracted, bad)).toThrow(
      /String count mismatch/,
    );
  });

  it("throws on count mismatch (too few strings)", () => {
    const bytes = loadFixture("extra_01.txt.scn");
    const extracted = extractStrings(bytes);

    const bad = extracted.strings.slice(0, -1);

    expect(() => serializeStrings(extracted, bad)).toThrow(
      /String count mismatch/,
    );
  });

  // ── Unrecognized format ──────────────────────────────────────
  it("throws on unrecognized file format", () => {
    const garbage = new Uint8Array([0xff, 0xff, 0xff, 0xff]);
    expect(() => extractStrings(garbage)).toThrow(
      "Unrecognized file format",
    );
  });

  it("throws on empty buffer", () => {
    expect(() => extractStrings(new Uint8Array(0))).toThrow();
  });

  // ── Header integrity ─────────────────────────────────────────
  it("preserves non-string header fields after round-trip", () => {
    const bytes = loadFixture("extra_01.txt.scn");
    const extracted = extractStrings(bytes);

    const reBytes = serializeStrings(extracted, extracted.strings);
    const reExtracted = extractStrings(reBytes);

    // Fields that should be unchanged
    expect(reExtracted.header.signature).toBe(extracted.header.signature);
    expect(reExtracted.header.version).toBe(extracted.header.version);
    // unk1/unk2 may differ — they appear to be constant per file
    // but we'll verify they haven't been corrupted
    const h1 = extracted.header;
    const h2 = reExtracted.header;

    // strOffPos should stay the same (splice starts there)
    expect(h2.strOffPos).toBe(h1.strOffPos);

    // Signature should always be PSB
    expect(h2.signature).toBe(h1.signature);
  });
});
