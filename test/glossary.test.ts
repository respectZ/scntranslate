import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadGlossary } from "../src/glossary/loader.js";
import { selectRelevantEntries } from "../src/glossary/inject.js";
import type { Glossary } from "../src/glossary/types.js";

let tmpDir: string;
let validPath: string;
let malformedPath: string;
let missingPath: string;

beforeAll(() => {
  tmpDir = mkdtempSync(join(tmpdir(), "scn-glossary-test-"));

  // Valid YAML with 3 characters and 2 terms
  validPath = join(tmpDir, "valid.yml");
  writeFileSync(
    validPath,
    [
      "characters:",
      '  咲來:',
      '    en: "Saki"',
      "    note: heroine",
      "  瞬:",
      '    en: "Shun"',
      "  ユウキ:",
      '    en: "Yuuki"',
      "terms:",
      "  魔法:",
      '    en: "Magic"',
      "  学校:",
      '    en: "School"',
      '    note: "academy"',
    ].join("\n"),
    "utf-8",
  );

  // YAML with one malformed entry (missing 'en')
  malformedPath = join(tmpDir, "malformed.yml");
  writeFileSync(
    malformedPath,
    [
      "characters:",
      '  咲來:',
      '    en: "Saki"',
      "  瞬:",
      "    note: no english here",
      "  ユウキ:",
      '    en: "Yuuki"',
    ].join("\n"),
    "utf-8",
  );

  // Non-existent path
  missingPath = join(tmpDir, "nope.yml");
});

afterAll(() => {
  rmSync(tmpDir, { recursive: true, force: true });
});

describe("loadGlossary", () => {
  it("loads valid YAML with characters and terms", () => {
    const glossary = loadGlossary(validPath);
    expect(glossary).not.toBeNull();
    expect(glossary!.characters).toHaveProperty("咲來");
    expect(glossary!.characters["咲來"]?.en).toBe("Saki");
    expect(glossary!.characters["咲來"]?.note).toBe("heroine");
    expect(glossary!.characters).toHaveProperty("瞬");
    expect(glossary!.characters["瞬"]?.en).toBe("Shun");
    expect(glossary!.characters).toHaveProperty("ユウキ");
    expect(glossary!.terms).toHaveProperty("魔法");
    expect(glossary!.terms["魔法"]?.en).toBe("Magic");
    expect(glossary!.terms).toHaveProperty("学校");
    expect(glossary!.terms["学校"]?.en).toBe("School");
    expect(glossary!.terms["学校"]?.note).toBe("academy");
  });

  it("returns null for undefined path", () => {
    expect(loadGlossary(undefined)).toBeNull();
  });

  it("returns null for null path", () => {
    expect(loadGlossary(null)).toBeNull();
  });

  it("returns null for missing file (ENOENT)", () => {
    expect(loadGlossary(missingPath)).toBeNull();
  });

  it("skips malformed entries missing 'en' but keeps valid ones", () => {
    const glossary = loadGlossary(malformedPath);
    expect(glossary).not.toBeNull();
    expect(glossary!.characters).toHaveProperty("咲來");
    expect(glossary!.characters["咲來"]?.en).toBe("Saki");
    // "瞬" should be skipped (no 'en')
    expect(glossary!.characters).not.toHaveProperty("瞬");
    expect(glossary!.characters).toHaveProperty("ユウキ");
  });

  it("returns empty glossary for non-object YAML root", () => {
    // Write a YAML file that is a scalar, not a mapping
    const scalarPath = join(tmpDir, "scalar.yml");
    writeFileSync(scalarPath, "just a string\n", "utf-8");
    const glossary = loadGlossary(scalarPath);
    expect(glossary).toEqual({ characters: {}, terms: {} });
  });
});

describe("selectRelevantEntries", () => {
  const glossary: Glossary = {
    characters: {
      咲來: { en: "Saki" },
      瞬: { en: "Shun" },
    },
    terms: {
      学校: { en: "School" },
      魔法: { en: "Magic" },
    },
  };

  it("filters only entries whose key appears in batch texts", () => {
    const result = selectRelevantEntries(glossary, ["咲來が走った"]);
    // "咲來" appears in text → included
    expect(result.characters).toHaveProperty("咲來");
    // "瞬" does not appear → excluded
    expect(result.characters).not.toHaveProperty("瞬");
    // terms: neither appears
    expect(result.terms).toEqual({});
  });

  it("returns empty glossary when glossary is null/undefined", () => {
    expect(selectRelevantEntries(null, ["咲來"])).toEqual({
      characters: {},
      terms: {},
    });
    expect(selectRelevantEntries(undefined, ["咲來"])).toEqual({
      characters: {},
      terms: {},
    });
  });

  it("matches terms via substring", () => {
    const result = selectRelevantEntries(glossary, ["魔法学校に行く"]);
    expect(result.characters).toEqual({});
    expect(result.terms).toHaveProperty("魔法");
    expect(result.terms).toHaveProperty("学校");
  });

  it("case-sensitive matching", () => {
    const result = selectRelevantEntries(glossary, ["SAKI"]);
    expect(result.characters).toEqual({});
  });

  it("empty batchTexts returns empty glossary", () => {
    const result = selectRelevantEntries(glossary, []);
    expect(result.characters).toEqual({});
    expect(result.terms).toEqual({});
  });
});
