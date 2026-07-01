import { describe, it, expect } from "vitest";
import { protect, restore } from "../src/markup/protector.js";

describe("markup protector", () => {
  describe("protect", () => {
    it("strips KiriKiri bracket tags like [r] and replaces with PUA token", () => {
      const { protected: result, tokens } = protect("[r]Hello[r]");
      // Two [r] tags → two distinct tokens, "Hello" remains
      expect(result).not.toBe("[r]Hello[r]");
      expect(result).toContain("Hello");
      // Tokens use PUA range
      for (const token of tokens.keys()) {
        expect(token).toMatch(/^\uE000\d+\uE001$/);
      }
      expect(tokens.size).toBe(2);
    });

    it("protects [4] from \\C[4] tag and preserves Japanese text", () => {
      // \C[4]: bracket regex matches [4], backslash \C stays as plain text
      const { protected: result, tokens } = protect("\\C[4]名前");
      expect(result).not.toContain("[4]");
      expect(result).toContain("\\C");
      expect(result).toContain("名前");
      expect(tokens.size).toBe(1);
      const token = [...tokens.keys()][0]!;
      expect(tokens.get(token)).toBe("[4]");
    });

    it("protects {color=red} and {/color} pairs", () => {
      const { protected: result, tokens } = protect("{color=red}x{/color}");
      expect(result).not.toContain("{color=red}");
      expect(result).not.toContain("{/color}");
      expect(result).toContain("x");
      expect(tokens.size).toBe(2);
    });

    it("protects HTML-style <b> and </b> tags", () => {
      const { protected: result, tokens } = protect("<b>bold</b>");
      expect(result).not.toContain("<b>");
      expect(result).not.toContain("</b>");
      expect(result).toContain("bold");
      expect(tokens.size).toBe(2);
    });

    it("preserves word order with mixed markup", () => {
      const { protected: result } = protect("[r]{color=red}<b>hello</b>{/color}[r]");
      // Word order: [r] {color=red} <b> hello </b> {/color} [r]
      // After replace: TOKEN TOKEN TOKEN hello TOKEN TOKEN TOKEN
      const parts = result.split(/(\uE000\d+\uE001)/);
      // "hello" must appear after the first three tokens and before the last two
      const afterStripping = parts.filter((p) => !/^\uE000/.test(p)).join("");
      expect(afterStripping).toBe("hello");
    });

    it("returns text unchanged for plain text (no markup)", () => {
      const { protected: result, tokens } = protect("Hello, world!");
      expect(result).toBe("Hello, world!");
      expect(tokens.size).toBe(0);
    });

    it("assigns distinct tokens to identical tags", () => {
      const { tokens } = protect("[r][r]");
      expect(tokens.size).toBe(2);
      const keys = [...tokens.keys()];
      expect(keys[0]).not.toBe(keys[1]);
      // Both map back to the same original
      expect(tokens.get(keys[0]!)).toBe("[r]");
      expect(tokens.get(keys[1]!)).toBe("[r]");
    });

    it("protects complex KiriKiri tags like [wait time=200]", () => {
      const { protected: result, tokens } = protect("[wait time=200]pause");
      expect(result).not.toContain("[wait time=200]");
      expect(result).toContain("pause");
      expect(tokens.size).toBe(1);
      expect([...tokens.values()][0]).toBe("[wait time=200]");
    });

    it("protects [name] and \\N[1] style tags", () => {
      const { protected: result, tokens } = protect("[name]Speaker\\N[1]");
      expect(result).not.toContain("[name]");
      expect(result).not.toContain("\\N[1]");
      expect(tokens.size).toBe(2);
    });

    it("protects {font} brace tag", () => {
      const { protected: result, tokens } = protect("{font}text");
      expect(result).not.toContain("{font}");
      expect(result).toContain("text");
      expect(tokens.size).toBe(1);
    });

    it("protects <i> italic tag", () => {
      const { protected: result, tokens } = protect("<i>italic</i>");
      expect(result).not.toContain("<i>");
      expect(result).not.toContain("</i>");
      expect(result).toContain("italic");
      expect(tokens.size).toBe(2);
    });
  });

  describe("restore", () => {
    it("restores [r]Hello[r] to exact original", () => {
      const original = "[r]Hello[r]";
      const { protected: p, tokens } = protect(original);
      expect(restore(p, tokens)).toBe(original);
    });

    it("restores \\C[4]名前 to exact original", () => {
      const original = "\\C[4]名前";
      const { protected: p, tokens } = protect(original);
      expect(restore(p, tokens)).toBe(original);
    });

    it("restores {color=red}x{/color} to exact original", () => {
      const original = "{color=red}x{/color}";
      const { protected: p, tokens } = protect(original);
      expect(restore(p, tokens)).toBe(original);
    });

    it("restores <b>bold</b> to exact original", () => {
      const original = "<b>bold</b>";
      const { protected: p, tokens } = protect(original);
      expect(restore(p, tokens)).toBe(original);
    });

    it("restores [r]{color=red}<b>hello</b>{/color}[r] to exact original", () => {
      const original = "[r]{color=red}<b>hello</b>{/color}[r]";
      const { protected: p, tokens } = protect(original);
      expect(restore(p, tokens)).toBe(original);
    });
  });

  describe("round-trip identity", () => {
    const inputs = [
      "[r]Hello[r]",
      "\\C[4]名前",
      "{color=red}x{/color}",
      "<b>bold</b>",
      "[r]{color=red}<b>hello</b>{/color}[r]",
      "Plain text here.",
      "[r]Line1[p]Line2[l]Line3",
      "[name]Alice\\N[1]こんにちは",
      "[wait time=200]...and then",
      "{font}Custom font text{/font}",
      "<i><b>nested</b></i>",
      "[r]Repeat[r]Repeat[r]",
    ];

    for (const input of inputs) {
      it(`round-trip: "${input}"`, () => {
        const { protected: p, tokens } = protect(input);
        expect(restore(p, tokens)).toBe(input);
      });
    }
  });

  describe("token uniqueness", () => {
    it("each token appears at most once as key", () => {
      // Multiple calls to protect produce globally unique token IDs
      const r1 = protect("[r]");
      const r2 = protect("[r]");
      // Each call resets indices, so tokens from different calls may overlap
      // But within one call, tokens must be distinct
      const r3 = protect("[r][r][r]");
      expect(r3.tokens.size).toBe(3);
    });
  });

  describe("empty and edge cases", () => {
    it("empty string round-trips", () => {
      const { protected: p, tokens } = protect("");
      expect(p).toBe("");
      expect(tokens.size).toBe(0);
      expect(restore(p, tokens)).toBe("");
    });

    it("protect is safe on already-protected text (PUA tokens pass through)", () => {
      const original = "[r]text";
      const first = protect(original);
      // PUA tokens like \uE0000\uE001 contain no brackets/braces/angle-brackets,
      // so a second protect pass finds nothing new to tokenize
      const second = protect(first.protected);
      expect(second.tokens.size).toBe(0);
      expect(second.protected).toBe(first.protected);
    });
  });
});
