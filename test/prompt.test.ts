import { describe, it, expect } from "vitest";
import { getDefaultSystemPrompt, loadSystemPrompt } from "../src/prompt/system.js";
import { buildBatchPrompt } from "../src/prompt/builder.js";
import type { Glossary } from "../src/glossary/types.js";

describe("getDefaultSystemPrompt", () => {
  it("returns a non-empty string", () => {
    const prompt = getDefaultSystemPrompt();
    expect(prompt).toBeTruthy();
    expect(typeof prompt).toBe("string");
  });

  it("contains formatting preservation clause", () => {
    const prompt = getDefaultSystemPrompt();
    expect(prompt).toMatch(/NEVER translate or modify placeholders/i);
    expect(prompt).toMatch(/Preserve all line breaks/i);
  });

  it("contains style guide section", () => {
    const prompt = getDefaultSystemPrompt();
    expect(prompt).toMatch(/STYLE GUIDE/i);
    expect(prompt).toMatch(/honorifics/);
    expect(prompt).toMatch(/Westernize/);
  });

  it("contains OUTPUT RULES section", () => {
    const prompt = getDefaultSystemPrompt();
    expect(prompt).toMatch(/OUTPUT RULES/i);
    expect(prompt).toMatch(/Output ONLY the translation/);
    expect(prompt).toMatch(/explicit content/);
  });

  it("is the same content as the bundled default-system.txt file", () => {
    const hardcoded = getDefaultSystemPrompt();
    const fromFile = loadSystemPrompt(); // loads default-system.txt
    expect(fromFile).toBe(hardcoded);
  });
});

describe("loadSystemPrompt", () => {
  it("returns default when no path provided", () => {
    const prompt = loadSystemPrompt();
    expect(prompt).toBeTruthy();
    expect(prompt).toMatch(/professional translator/);
  });
});

describe("buildBatchPrompt", () => {
  const glossary: Glossary = {
    characters: {
      咲來: { en: "Saki" },
      瞬: { en: "Shun" },
    },
    terms: {
      学校: { en: "School", note: "academy" },
      魔法: { en: "Magic" },
    },
  };

  it("injects glossary: character whose key appears in batch", () => {
    const { system } = buildBatchPrompt(
      [{ id: 1, text: "咲來が走った" }],
      glossary,
    );
    // "咲來" appears in batch text → injected
    expect(system).toContain("咲來 → Saki");
    // "瞬" does NOT appear → excluded
    expect(system).not.toContain("瞬 →");
  });

  it("does NOT inject character whose key is absent from batch", () => {
    const { system } = buildBatchPrompt(
      [{ id: 1, text: "hello world" }],
      glossary,
    );
    expect(system).not.toContain("咲來 →");
    expect(system).not.toContain("瞬 →");
    expect(system).toContain("No character names in this batch");
  });

  it("empty glossary → placeholder text in system prompt", () => {
    const { system } = buildBatchPrompt(
      [{ id: 1, text: "hello" }],
      null,
    );
    expect(system).toContain("No character names in this batch");
    expect(system).toContain("No specialized terms in this batch");
  });

  it("null glossary → placeholder text", () => {
    const { system } = buildBatchPrompt(
      [{ id: 1, text: "hello" }],
      null,
    );
    expect(system).toContain("No character names in this batch");
  });

  it("undefined glossary → placeholder text", () => {
    const { system } = buildBatchPrompt(
      [{ id: 1, text: "hello" }],
      undefined,
    );
    expect(system).toContain("No character names in this batch");
  });

  it("injects terminology entries with notes", () => {
    const { system } = buildBatchPrompt(
      [{ id: 1, text: "魔法学校" }],
      glossary,
    );
    expect(system).toContain("魔法 → Magic");
    expect(system).toContain("学校 → School  # academy");
  });

  it("user prompt is valid JSON with correct IDs", () => {
    const { user } = buildBatchPrompt(
      [
        { id: 1, text: "line one" },
        { id: 2, text: "line two" },
        { id: 3, text: "line three" },
      ],
      null,
    );

    // Extract the JSON after "Lines to translate:"
    const marker = "Lines to translate:";
    const markerIdx = user.indexOf(marker);
    const jsonStr = user.slice(markerIdx + marker.length).trim();
    const parsed = JSON.parse(jsonStr);

    expect(parsed).toHaveProperty("lines");
    expect(Array.isArray(parsed.lines)).toBe(true);
    expect(parsed.lines).toHaveLength(3);
    expect(parsed.lines[0]).toEqual({ id: 1, text: "line one" });
    expect(parsed.lines[1]).toEqual({ id: 2, text: "line two" });
    expect(parsed.lines[2]).toEqual({ id: 3, text: "line three" });
  });

  it("custom source/target languages fill correctly", () => {
    const { system } = buildBatchPrompt(
      [{ id: 1, text: "hello" }],
      null,
      "Korean",
      "Chinese",
    );
    expect(system).toContain("from Korean to Chinese");
  });

  it("default source/target languages are Japanese/English", () => {
    const { system } = buildBatchPrompt(
      [{ id: 1, text: "hello" }],
      null,
    );
    expect(system).toContain("from Japanese to English");
  });

  it("user prompt mentions correct languages", () => {
    const { user } = buildBatchPrompt(
      [{ id: 1, text: "coucou" }],
      null,
      "French",
      "Spanish",
    );
    expect(user).toContain("French");
    expect(user).toContain("Spanish");
  });

  it("user prompt instructs JSON response format", () => {
    const { user } = buildBatchPrompt(
      [{ id: 1, text: "test" }],
      null,
    );
    expect(user).toMatch(/"translations"/);
    expect(user).toMatch(/"id"/);
    expect(user).toMatch(/"text"/);
  });

  it("user prompt contains preservation instructions", () => {
    const { user } = buildBatchPrompt(
      [{ id: 1, text: "test" }],
      null,
    );
    expect(user).toMatch(/Preserve ALL line breaks/i);
    expect(user).toMatch(/placeholders/);
  });
});
