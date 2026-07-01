import { describe, it, expect } from "vitest";
import {
  validateBatchResponse,
  countPlaceholders,
  type ValidationResult,
} from "../src/llm/validator.js";
import { translateBatchWithPolicy } from "../src/llm/policy.js";
import type { ChatMessage, ChatOptions, LlmClient } from "../src/llm/client.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Create a mock LlmClient that returns predefined responses in order. */
function mockClient(...responses: string[]): LlmClient {
  let callCount = 0;
  return {
    async chat(_messages: ChatMessage[], _opts?: ChatOptions): Promise<string> {
      const resp = responses[callCount] ?? responses[responses.length - 1]!;
      callCount++;
      return resp;
    },
  };
}

/** JSON string for a valid translations-shape response. */
function validJson(...entries: Array<{ id: number; text: string }>): string {
  return JSON.stringify({ translations: entries });
}

/** JSON string for a valid lines-shape response. */
function validLinesJson(...entries: Array<{ id: number; text: string }>): string {
  return JSON.stringify({ lines: entries });
}

// ---------------------------------------------------------------------------
// countPlaceholders
// ---------------------------------------------------------------------------

describe("countPlaceholders", () => {
  it("returns 0 for text with no placeholder", () => {
    expect(countPlaceholders("Hello world")).toBe(0);
  });

  it("counts single placeholder", () => {
    expect(countPlaceholders("a \uE000 b")).toBe(1);
  });

  it("counts multiple placeholders", () => {
    expect(countPlaceholders("\uE000 \uE000 \uE000")).toBe(3);
  });

  it("returns 0 for empty string", () => {
    expect(countPlaceholders("")).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// validateBatchResponse — happy path
// ---------------------------------------------------------------------------

describe("validateBatchResponse", () => {
  describe("happy path", () => {
    it("parses valid translations shape", () => {
      const result = validateBatchResponse(
        validJson({ id: 1, text: "Hi" }),
        [1],
      );
      expect(result.translations.get(1)).toBe("Hi");
      expect(result.errors).toHaveLength(0);
    });

    it("parses valid lines shape", () => {
      const result = validateBatchResponse(
        validLinesJson({ id: 5, text: "Hello" }),
        [5],
      );
      expect(result.translations.get(5)).toBe("Hello");
      expect(result.errors).toHaveLength(0);
    });

    it("handles multiple entries", () => {
      const result = validateBatchResponse(
        validJson({ id: 1, text: "A" }, { id: 2, text: "B" }),
        [1, 2],
      );
      expect(result.translations.get(1)).toBe("A");
      expect(result.translations.get(2)).toBe("B");
      expect(result.errors).toHaveLength(0);
    });
  });

  // -----------------------------------------------------------------------
  // Code-fence unwrapping
  // -----------------------------------------------------------------------

  describe("code-fence unwrapping", () => {
    it("strips ```json fence", () => {
      const raw = '```json\n' + validJson({ id: 1, text: "Hi" }) + '\n```';
      const result = validateBatchResponse(raw, [1]);
      expect(result.translations.get(1)).toBe("Hi");
      expect(result.errors).toHaveLength(0);
    });

    it("strips plain ``` fence", () => {
      const raw = '```\n' + validJson({ id: 1, text: "Hi" }) + '\n```';
      const result = validateBatchResponse(raw, [1]);
      expect(result.translations.get(1)).toBe("Hi");
      expect(result.errors).toHaveLength(0);
    });

    it("strips leading/trailing prose around fence", () => {
      const raw =
        'Here is the translation:\n```json\n' +
        validJson({ id: 1, text: "Hi" }) +
        '\n```\nHope that helps!';
      const result = validateBatchResponse(raw, [1]);
      expect(result.translations.get(1)).toBe("Hi");
      expect(result.errors).toHaveLength(0);
    });
  });

  // -----------------------------------------------------------------------
  // Error: malformed JSON
  // -----------------------------------------------------------------------

  describe("malformed JSON", () => {
    it("returns parse error for non-JSON string", () => {
      const result = validateBatchResponse("not json at all", [1]);
      expect(result.translations.size).toBe(0);
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]).toMatch(/Failed to parse JSON/i);
    });

    it("returns parse error for truncated JSON", () => {
      const result = validateBatchResponse('{"translations":[{"id":1,"te', [1]);
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]).toMatch(/Failed to parse JSON/i);
    });
  });

  // -----------------------------------------------------------------------
  // Error: missing IDs
  // -----------------------------------------------------------------------

  describe("missing IDs", () => {
    it("detects missing ID when expectedIds has more entries", () => {
      const result = validateBatchResponse(
        validJson({ id: 1, text: "A" }),
        [1, 2],
      );
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]).toMatch(/missing.*2/i);
    });

    it("detects multiple missing IDs", () => {
      const result = validateBatchResponse(
        validJson({ id: 1, text: "A" }),
        [1, 2, 3],
      );
      expect(result.errors).toHaveLength(2);
      expect(result.errors.some((e) => e.includes("2"))).toBe(true);
      expect(result.errors.some((e) => e.includes("3"))).toBe(true);
    });
  });

  // -----------------------------------------------------------------------
  // Error: extra IDs
  // -----------------------------------------------------------------------

  describe("extra IDs", () => {
    it("detects unexpected extra ID", () => {
      const result = validateBatchResponse(
        validJson({ id: 1, text: "A" }, { id: 2, text: "B" }),
        [1],
      );
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]).toMatch(/unexpected.*2/i);
    });

    it("detects multiple extra IDs", () => {
      const result = validateBatchResponse(
        validJson(
          { id: 1, text: "A" },
          { id: 2, text: "B" },
          { id: 3, text: "C" },
        ),
        [1],
      );
      expect(result.errors).toHaveLength(2);
      expect(result.errors.some((e) => e.includes("2"))).toBe(true);
      expect(result.errors.some((e) => e.includes("3"))).toBe(true);
    });
  });

  // -----------------------------------------------------------------------
  // Error: shape validation
  // -----------------------------------------------------------------------

  describe("shape validation", () => {
    it("rejects non-object JSON", () => {
      const result = validateBatchResponse("[]", [1]);
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]).toMatch(/object.*array|not.*object/i);
    });

    it("rejects object with no array property", () => {
      const result = validateBatchResponse('{"foo": "bar"}', [1]);
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]).toMatch(/translations.*array|lines.*array|no array/i);
    });
  });

  // -----------------------------------------------------------------------
  // Placeholder integrity
  // -----------------------------------------------------------------------

  describe("placeholder integrity", () => {
    it("detects placeholder count mismatch", () => {
      const result = validateBatchResponse(
        validJson({ id: 1, text: "\uE000 Hello" }), // 1 placeholder
        [1],
        new Map([[1, 2]]), // expected: 2 placeholders
      );
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]).toMatch(
        /placeholder count mismatch.*id 1.*expected 2.*got 1/i,
      );
    });

    it("passes when placeholder counts match", () => {
      const result = validateBatchResponse(
        validJson({ id: 1, text: "\uE000 \uE000" }),
        [1],
        new Map([[1, 2]]),
      );
      expect(result.errors).toHaveLength(0);
    });

    it("skips check when expectedPlaceholderCounts not provided", () => {
      const result = validateBatchResponse(
        validJson({ id: 1, text: "\uE000" }),
        [1],
      );
      expect(result.errors).toHaveLength(0);
    });
  });

  // -----------------------------------------------------------------------
  // Multiple error types at once
  // -----------------------------------------------------------------------

  describe("multiple error types", () => {
    it("collects missing + placeholder errors together", () => {
      const result = validateBatchResponse(
        validJson({ id: 1, text: "\uE000" }),
        [1, 2],
        new Map([
          [1, 2],
          [2, 0],
        ]),
      );
      expect(result.errors.length).toBeGreaterThanOrEqual(2);
      const missing = result.errors.find((e) =>
        e.toLowerCase().includes("missing"),
      );
      const placeholder = result.errors.find((e) =>
        e.toLowerCase().includes("placeholder"),
      );
      expect(missing).toBeTruthy();
      expect(placeholder).toBeTruthy();
    });
  });
});

// ---------------------------------------------------------------------------
// translateBatchWithPolicy
// ---------------------------------------------------------------------------

describe("translateBatchWithPolicy", () => {
  describe("happy path — no retries needed", () => {
    it("returns valid translations on first success", async () => {
      const client = mockClient(validJson({ id: 1, text: "Hello" }));
      const result = await translateBatchWithPolicy(
        client,
        "system",
        "user",
        [1],
        2,
        "simple-retry",
      );
      expect(result.translations.get(1)).toBe("Hello");
      expect(result.errors).toHaveLength(0);
      expect(result.skipped).toBe(false);
    });
  });

  describe("retry on error — simple-retry", () => {
    it("retries and succeeds when second attempt is valid", async () => {
      const client = mockClient(
        "garbage", // attempt 1 → malformed
        validJson({ id: 1, text: "Recovered" }), // attempt 2 → valid
      );
      const result = await translateBatchWithPolicy(
        client,
        "system",
        "user",
        [1],
        1, // maxRetries = 1 → 2 attempts total
        "simple-retry",
      );
      expect(result.translations.get(1)).toBe("Recovered");
      expect(result.errors).toHaveLength(0);
      expect(result.skipped).toBe(false);
    });

    it("throws after exhausting retries", async () => {
      const client = mockClient("garbage", "also garbage", "still garbage");
      await expect(
        translateBatchWithPolicy(client, "system", "user", [1], 2, "simple-retry"),
      ).rejects.toThrow();
    });
  });

  describe("retry-skip-abort policy", () => {
    it("returns skipped=true after exhausting retries instead of throwing", async () => {
      const client = mockClient("garbage", "still garbage");
      const result = await translateBatchWithPolicy(
        client,
        "system",
        "user",
        [1],
        1, // 2 attempts total
        "retry-skip-abort",
      );
      expect(result.translations.size).toBe(0);
      expect(result.errors.length).toBeGreaterThan(0);
      expect(result.skipped).toBe(true);
    });

    it("succeeds on retry before exhaustion", async () => {
      const client = mockClient(
        "garbage",
        validJson({ id: 1, text: "Fixed" }),
      );
      const result = await translateBatchWithPolicy(
        client,
        "system",
        "user",
        [1],
        2,
        "retry-skip-abort",
      );
      expect(result.translations.get(1)).toBe("Fixed");
      expect(result.errors).toHaveLength(0);
      expect(result.skipped).toBe(false);
    });
  });

  describe("retry message includes context", () => {
    it("passes errors context on retry via system prompt", async () => {
      const calls: string[] = [];
      const client: LlmClient = {
        async chat(messages: ChatMessage[], _opts?: ChatOptions): Promise<string> {
          const systemMsg = messages.find((m) => m.role === "system")?.content ?? "";
          calls.push(systemMsg);
          if (calls.length === 1) return "garbage";
          return validJson({ id: 1, text: "Ok" });
        },
      };
      await translateBatchWithPolicy(client, "base system", "user", [1], 2, "simple-retry");
      // After first failure, the retry should include an error-hint in the system prompt
      expect(calls.length).toBe(2);
      // The original system prompt should appear in both calls
      expect(calls[0]).toContain("base system");
      expect(calls[1]).toContain("base system");
      // The retry prompt should mention the error
      expect(calls[1]).toMatch(/error|invalid|previous/i);
    });
  });
});
