import { describe, it, expect, afterEach } from "vitest";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rmSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { TranslationCache } from "../src/cache/translation-cache.js";
import {
  runTranslation,
  type StringEntry,
  type RunOptions,
  type RunResult,
} from "../src/llm/runner.js";
import type { LlmClient, ChatMessage, ChatOptions } from "../src/llm/client.js";

// ---- Helpers ----------------------------------------------------------------

interface CallCounter {
  count: number;
}

/** Parse the `"lines"` array from a batch user-prompt. */
function parseLinesFromPrompt(userContent: string): Array<{ id: number; text: string }> {
  const match = userContent.match(/"lines"\s*:\s*(\[[\s\S]*?\])\s*\}$/);
  if (!match) return [];
  return JSON.parse(match[1]!) as Array<{ id: number; text: string }>;
}

/** A mock LLM that returns `T{id}` for every line in the batch. */
function makeBatchMock(failOnCalls?: number[]): {
  client: LlmClient;
  counter: CallCounter;
} {
  const counter: CallCounter = { count: 0 };
  const failSet = new Set(failOnCalls ?? []);
  const client: LlmClient = {
    async chat(messages: ChatMessage[], _opts?: ChatOptions): Promise<string> {
      counter.count++;
      if (failSet.has(counter.count)) {
        return "this is not valid json }}}}}";
      }
      const userMsg = messages.find((m) => m.role === "user")?.content ?? "";
      const lines = parseLinesFromPrompt(userMsg);
      const translations = lines.map((l) => ({ id: l.id, text: `T${l.id}` }));
      return JSON.stringify({ translations });
    },
  };
  return { client, counter };
}

/** A mock that echoes each line's *protected* text back (plus an optional suffix). */
function makeEchoMock(suffix = ""): LlmClient {
  return {
    async chat(messages: ChatMessage[], _opts?: ChatOptions): Promise<string> {
      const userMsg = messages.find((m) => m.role === "user")?.content ?? "";
      const lines = parseLinesFromPrompt(userMsg);
      const translations = lines.map((l) => ({ id: l.id, text: l.text + suffix }));
      return JSON.stringify({ translations });
    },
  };
}

/** Unique temp-db path. */
function tempDbPath(): string {
  return join(tmpdir(), `test-runner-${randomBytes(6).toString("hex")}.db`);
}

/** Shared cleanup registry. */
const cleanupPaths: string[] = [];
afterEach(() => {
  for (const p of cleanupPaths.splice(0)) {
    try {
      rmSync(p, { force: true });
    } catch {
      /* ignore */
    }
  }
});

/** Create a temp cache + register cleanup. */
function tempCache(): TranslationCache {
  const p = tempDbPath();
  cleanupPaths.push(p);
  return new TranslationCache(p);
}

/** Build RunOptions with sensible defaults, overriding as needed. */
function defaults(
  overrides: Partial<RunOptions["config"]> & {
    client: LlmClient;
    cache: TranslationCache;
    onProgress?: RunOptions["onProgress"];
  },
): RunOptions {
  return {
    client: overrides.client,
    cache: overrides.cache,
    glossary: null,
    config: {
      batchSize: overrides.batchSize ?? 10,
      concurrency: overrides.concurrency ?? 1,
      maxRetries: overrides.maxRetries ?? 0,
      retryPolicy: overrides.retryPolicy ?? "simple-retry",
      skipIfNoCJK: overrides.skipIfNoCJK ?? false,
      sourceLang: overrides.sourceLang ?? "Japanese",
      targetLang: overrides.targetLang ?? "English",
      model: overrides.model ?? "test-model",
    },
    onProgress: overrides.onProgress,
  };
}

/** Generate `n` Japanese test strings: `"日本語テキスト{i}"` with IDs 0..n-1. */
function jpStrings(n: number): StringEntry[] {
  return Array.from({ length: n }, (_, i) => ({
    id: i,
    text: `日本語テキスト${i}`,
    speaker: "",
  }));
}

/** Generate `n` English test strings: `"English text {i}"`. */
function enStrings(n: number): StringEntry[] {
  return Array.from({ length: n }, (_, i) => ({
    id: i,
    text: `English text ${i}`,
    speaker: "",
  }));
}

// ---- Tests ------------------------------------------------------------------

describe("runTranslation", () => {
  // -- 1. Full translation ---------------------------------------------------

  it("translates all 30 strings with batchSize=10", async () => {
    const cache = tempCache();
    const { client } = makeBatchMock();
    const strings = jpStrings(30);

    const result = await runTranslation(
      strings,
      defaults({ client, cache, batchSize: 10, concurrency: 2 }),
    );

    expect(result.translated).toHaveLength(30);
    expect(result.errors).toHaveLength(0);
    for (let i = 0; i < 30; i++) {
      expect(result.translated[i]).toBe(`T${i}`);
    }

    // All 30 should now be in cache
    for (let i = 0; i < 30; i++) {
      const row = cache.get(strings[i]!.text, strings[i]!.speaker ?? "");
      expect(row, `cache miss for ${i}`).not.toBeNull();
      expect(row!.translation).toBe(`T${i}`);
    }

    cache.close();
  });

  // -- 2. Cache pre-seeded ---------------------------------------------------

  it("uses cached translations for pre-seeded entries", async () => {
    const cache = tempCache();

    // Pre-seed IDs 0-9
    for (let i = 0; i < 10; i++) {
      cache.set(`日本語テキスト${i}`, "", `CACHED-T${i}`, {
        model: "test-model",
        sourceLang: "Japanese",
        targetLang: "English",
      });
    }

    const { client, counter } = makeBatchMock();
    const strings = jpStrings(30);

    const result = await runTranslation(
      strings,
      defaults({ client, cache, batchSize: 10, concurrency: 1 }),
    );

    expect(result.translated).toHaveLength(30);
    expect(result.errors).toHaveLength(0);

    // Cached entries preserved
    for (let i = 0; i < 10; i++) {
      expect(result.translated[i]).toBe(`CACHED-T${i}`);
    }
    // New entries translated by mock
    for (let i = 10; i < 30; i++) {
      expect(result.translated[i]).toBe(`T${i}`);
    }

    // Mock should have been called for 2 batches (20 pending strings)
    expect(counter.count).toBe(2);

    cache.close();
  });

  // -- 3. Skip on error (retry-skip-abort) -----------------------------------

  it("fills error slots with protected text and continues", async () => {
    const cache = tempCache();
    // Fail on batch 2 of 3 (strings 10-19)
    const { client } = makeBatchMock([2]);
    const strings = jpStrings(30);

    const result = await runTranslation(
      strings,
      defaults({
        client,
        cache,
        batchSize: 10,
        concurrency: 1,
        maxRetries: 0,
        retryPolicy: "retry-skip-abort",
      }),
    );

    // ---- 7. Output length invariant ----
    expect(result.translated).toHaveLength(30);
    expect(result.errors.length).toBeGreaterThanOrEqual(10);

    // Batch 1 (IDs 0-9) — should be translated
    for (let i = 0; i < 10; i++) {
      expect(result.translated[i]).toBe(`T${i}`);
    }

    // Batch 2 (IDs 10-19) — should be original protected text (Japanese with no markup, so protected === original)
    for (let i = 10; i < 20; i++) {
      expect(result.translated[i]).toBe(strings[i]!.text);
    }

    // Batch 3 (IDs 20-29) — should be translated
    for (let i = 20; i < 30; i++) {
      expect(result.translated[i]).toBe(`T${i}`);
    }

    // Error entries should have ids 10-19
    const errorIds = result.errors.map((e) => e.id).sort((a, b) => a - b);
    expect(errorIds).toEqual(Array.from({ length: 10 }, (_, i) => i + 10));

    cache.close();
  });

  // -- 4. Full cache replay --------------------------------------------------

  it("makes zero API calls when all strings are cached", async () => {
    const cache = tempCache();
    const strings = jpStrings(30);

    // First run — populate cache
    const { client: client1 } = makeBatchMock();
    await runTranslation(
      strings,
      defaults({ client: client1, cache, batchSize: 10 }),
    );

    // Second run — everything should come from cache
    const { client: client2, counter } = makeBatchMock();
    const result = await runTranslation(
      strings,
      defaults({ client: client2, cache, batchSize: 10 }),
    );

    expect(counter.count).toBe(0);
    expect(result.translated).toHaveLength(30);
    expect(result.errors).toHaveLength(0);
    for (let i = 0; i < 30; i++) {
      expect(result.translated[i]).toBe(`T${i}`);
    }

    cache.close();
  });

  // -- 5. CJK skip -----------------------------------------------------------

  it("skips ASCII-only strings and passes them through verbatim", async () => {
    const cache = tempCache();
    const { client, counter } = makeBatchMock();

    // 5 strings: Japanese, ASCII, Japanese, ASCII, ASCII
    const strings: StringEntry[] = [
      { id: 0, text: "こんにちは", speaker: "" },
      { id: 1, text: "Hello world", speaker: "" },
      { id: 2, text: "日本語テスト", speaker: "" },
      { id: 3, text: "Good morning", speaker: "" },
      { id: 4, text: "Test line", speaker: "" },
    ];

    const result = await runTranslation(
      strings,
      defaults({
        client,
        cache,
        batchSize: 2,
        skipIfNoCJK: true,
      }),
    );

    // Only 2 CJK strings → 1 batch → 1 API call
    expect(counter.count).toBe(1);

    // CJK strings translated
    expect(result.translated[0]).toBe("T0");
    expect(result.translated[2]).toBe("T2");

    // ASCII strings pass through verbatim
    expect(result.translated[1]).toBe("Hello world");
    expect(result.translated[3]).toBe("Good morning");
    expect(result.translated[4]).toBe("Test line");

    // ASCII strings should be cached
    expect(cache.get("Hello world", "")?.translation).toBe("Hello world");
    expect(cache.get("Good morning", "")?.translation).toBe("Good morning");
    expect(cache.get("Test line", "")?.translation).toBe("Test line");

    cache.close();
  });

  // -- 6. Markup round-trip --------------------------------------------------

  it("restores markup tags after translation", async () => {
    const cache = tempCache();
    const client = makeEchoMock("→EN");

    const strings: StringEntry[] = [
      { id: 0, text: "Hello[r]world[/r]today", speaker: "" },
      { id: 1, text: "[name]Hero[/name]: Let's go!", speaker: "" },
      { id: 2, text: "Plain text without tags", speaker: "" },
    ];

    const result = await runTranslation(
      strings,
      defaults({ client, cache, batchSize: 5 }),
    );

    // Each result should have markup restored (not PUA tokens)
    expect(result.translated[0]).toContain("[r]");
    expect(result.translated[0]).toContain("[/r]");
    expect(result.translated[0]).not.toContain("\uE000");

    expect(result.translated[1]).toContain("[name]");
    expect(result.translated[1]).toContain("[/name]");
    expect(result.translated[1]).not.toContain("\uE000");

    // Plain text just echoed with suffix
    expect(result.translated[2]).toBe("Plain text without tags→EN");

    cache.close();
  });

  // -- 7. Output length invariant --------------------------------------------

  it("always returns result.translated.length === strings.length", async () => {
    const cache = tempCache();

    // Run the error-skip scenario
    const { client } = makeBatchMock([2]);
    const strings = jpStrings(30);

    const result = await runTranslation(
      strings,
      defaults({
        client,
        cache,
        batchSize: 10,
        concurrency: 1,
        maxRetries: 0,
        retryPolicy: "retry-skip-abort",
      }),
    );

    expect(result.translated.length).toBe(strings.length);
    // No undefined slots
    for (const t of result.translated) {
      expect(t).toBeDefined();
      expect(typeof t).toBe("string");
    }

    cache.close();
  });

  // -- 8. Empty input --------------------------------------------------------

  it("handles empty input gracefully", async () => {
    const cache = tempCache();
    const { client, counter } = makeBatchMock();

    const result = await runTranslation([], defaults({ client, cache }));
    expect(result.translated).toEqual([]);
    expect(result.errors).toEqual([]);
    expect(counter.count).toBe(0);

    cache.close();
  });

  // -- 9. Progress callback --------------------------------------------------

  it("calls onProgress after each batch with correct counts", async () => {
    const cache = tempCache();
    const { client } = makeBatchMock();
    const strings = jpStrings(30);

    const progressCalls: Array<{ done: number; total: number }> = [];
    const onProgress = (done: number, total: number) => {
      progressCalls.push({ done, total });
    };

    await runTranslation(
      strings,
      defaults({
        client,
        cache,
        batchSize: 10,
        concurrency: 1,
        onProgress,
      }),
    );

    // 3 batches of 10
    expect(progressCalls).toHaveLength(3);
    expect(progressCalls[0]).toEqual({ done: 10, total: 30 });
    expect(progressCalls[1]).toEqual({ done: 20, total: 30 });
    expect(progressCalls[2]).toEqual({ done: 30, total: 30 });

    cache.close();
  });
});
