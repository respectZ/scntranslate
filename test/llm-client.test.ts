import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Semaphore } from "../src/llm/concurrency.js";
import { LlmClient } from "../src/llm/client.js";
import type { LlmConfig, ChatMessage } from "../src/llm/client.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Build a minimal LlmConfig for testing. */
function testConfig(overrides: Partial<LlmConfig> = {}): LlmConfig {
  return {
    baseURL: "http://localhost:11434/v1",
    apiKey: "test-key",
    model: "test-model",
    concurrency: 4,
    requestTimeoutMs: 5000,
    maxRetries: 3,
    temperature: 0.3,
    ...overrides,
  };
}

/** Canned chat messages. */
const messages: ChatMessage[] = [
  { role: "system", content: "You are a translator." },
  { role: "user", content: "Hello" },
];

/** Create a fetch Response from a plain object body. */
function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

// ---------------------------------------------------------------------------
// Store original fetch so we can restore it.
// ---------------------------------------------------------------------------
const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

// ===========================================================================
// Semaphore
// ===========================================================================

describe("Semaphore", () => {
  it("constructor rejects count < 1", () => {
    expect(() => new Semaphore(0)).toThrow(RangeError);
    expect(() => new Semaphore(-1)).toThrow(RangeError);
  });

  it("acquire / release round-trip with count=1", async () => {
    const sem = new Semaphore(1);
    await sem.acquire();
    // A second acquire should not resolve until we release — we test that
    // by using a short timeout.
    let acquired = false;
    const p = sem.acquire().then(() => {
      acquired = true;
    });
    // Give the microtask queue a chance
    await new Promise((r) => setTimeout(r, 10));
    expect(acquired).toBe(false);
    sem.release();
    await p;
    expect(acquired).toBe(true);
  });

  it("withLock runs fn and releases even on error", async () => {
    const sem = new Semaphore(1);
    const order: string[] = [];

    await expect(
      sem.withLock(async () => {
        order.push("start");
        throw new Error("boom");
      })
    ).rejects.toThrow("boom");

    // Slot should be freed — next withLock must succeed.
    await sem.withLock(async () => {
      order.push("after-error");
    });

    expect(order).toEqual(["start", "after-error"]);
  });

  it("withLock returns fn result", async () => {
    const sem = new Semaphore(2);
    const result = await sem.withLock(async () => 42);
    expect(result).toBe(42);
  });

  it("max concurrency is respected (5 tasks, count=2)", async () => {
    const sem = new Semaphore(2);
    let active = 0;
    let maxActive = 0;

    const tasks = Array.from({ length: 5 }, (_, i) =>
      sem.withLock(async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 30));
        active--;
        return i;
      })
    );

    await Promise.all(tasks);
    expect(maxActive).toBe(2);
  });

  it("waiters are resolved in FIFO order", async () => {
    const sem = new Semaphore(1);
    const order: number[] = [];

    // Acquire the only slot
    await sem.acquire();

    // Queue three waiters
    const p1 = sem.acquire().then(() => order.push(1));
    const p2 = sem.acquire().then(() => order.push(2));
    const p3 = sem.acquire().then(() => order.push(3));

    // Release one at a time
    sem.release();
    await p1;
    sem.release();
    await p2;
    sem.release();
    await p3;

    expect(order).toEqual([1, 2, 3]);
  });
});

// ===========================================================================
// LlmClient
// ===========================================================================

describe("LlmClient", () => {
  // ── Happy path ────────────────────────────────────────────────────────

  it("chat() POSTs to /chat/completions and returns content", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      jsonResponse({ choices: [{ message: { content: "Bonjour" } }] })
    );

    const client = new LlmClient(testConfig());
    const result = await client.chat(messages);

    expect(result).toBe("Bonjour");
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);

    const [url, init] = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:11434/v1/chat/completions");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({
      Authorization: "Bearer test-key",
      "Content-Type": "application/json",
    });

    const body = JSON.parse(init.body as string);
    expect(body.model).toBe("test-model");
    expect(body.messages).toEqual(messages);
    expect(body.temperature).toBe(0.3);
    expect(body.max_tokens).toBeUndefined();
    expect(body.response_format).toBeUndefined();
  });

  it("chat() passes maxTokens and responseFormat opts", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      jsonResponse({ choices: [{ message: { content: "ok" } }] })
    );

    const client = new LlmClient(testConfig());
    await client.chat(messages, { maxTokens: 256, responseFormat: { type: "json_object" } });

    const [, init] = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.max_tokens).toBe(256);
    expect(body.response_format).toEqual({ type: "json_object" });
  });

  // ── Retry on 429 ──────────────────────────────────────────────────────

  it("retries on 429 and succeeds on second attempt", async () => {
    globalThis.fetch = vi
      .fn()
      .mockRejectedValueOnce(
        // Simulate a network fetch that gets a 429 response body
        (async () => {
          // Actually fetch returns a Response even for errors, so we mock
          // with a real Response object having status 429.
          // But vitest mockResolvedValue/resolved works with Response objects.
        })()
      );

    // Better approach: use mockResolvedValue with a 429 Response (fetch doesn't
    // throw on HTTP errors — it returns the Response).
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(
          { error: { message: "Rate limited" } },
          429,
          { "Retry-After": "1" }
        )
      )
      .mockResolvedValueOnce(
        jsonResponse({ choices: [{ message: { content: "retried-ok" } }] })
      );

    const client = new LlmClient(testConfig());
    const result = await client.chat(messages);

    expect(result).toBe("retried-ok");
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  });

  // ── Retry on 5xx ──────────────────────────────────────────────────────

  it("retries on 500 and succeeds on second attempt", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: "boom" }, 500))
      .mockResolvedValueOnce(
        jsonResponse({ choices: [{ message: { content: "after-500" } }] })
      );

    const client = new LlmClient(testConfig());
    const result = await client.chat(messages);

    expect(result).toBe("after-500");
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  });

  // ── No retry on 4xx (except 429) ─────────────────────────────────────

  it("throws immediately on 400 without retrying", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      jsonResponse({ error: { message: "Bad request" } }, 400)
    );

    const client = new LlmClient(testConfig());
    await expect(client.chat(messages)).rejects.toThrow(/400/);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it("throws immediately on 401 without retrying", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      jsonResponse({ error: { message: "Unauthorized" } }, 401)
    );

    const client = new LlmClient(testConfig());
    await expect(client.chat(messages)).rejects.toThrow(/401/);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  // ── Retry on network error (fetch rejection) ──────────────────────────

  it("retries on network error (fetch throws), exhausts retries, then throws", { timeout: 15000 }, async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError("fetch failed"));

    const client = new LlmClient(testConfig());
    await expect(client.chat(messages)).rejects.toThrow(/fetch failed/);
    // maxRetries=3 → 4 total attempts (initial + 3 retries)
    expect(globalThis.fetch).toHaveBeenCalledTimes(4);
  });

  // ── Timeout / AbortError ──────────────────────────────────────────────

  it("retries on AbortError / TimeoutError, exhausts retries, then throws", { timeout: 15000 }, async () => {
    // Simulate AbortSignal.timeout() causing an AbortError
    globalThis.fetch = vi.fn().mockRejectedValue(
      Object.assign(new Error("The operation was aborted"), { name: "AbortError" })
    );

    const client = new LlmClient(testConfig());
    await expect(client.chat(messages)).rejects.toThrow(/aborted/);
    expect(globalThis.fetch).toHaveBeenCalledTimes(4);
  });

  // ── Retry-After header on 429 is respected ────────────────────────────

  it("uses Retry-After header value for 429 backoff", async () => {
    // Use a very short Retry-After value so the test runs fast.
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ error: "rate limited" }, 429, { "Retry-After": "0.01" })
      )
      .mockResolvedValueOnce(
        jsonResponse({ choices: [{ message: { content: "after-retry-after" } }] })
      );

    const client = new LlmClient(testConfig());
    const start = Date.now();
    const result = await client.chat(messages);
    const elapsed = Date.now() - start;

    expect(result).toBe("after-retry-after");
    // With Retry-After=0.01s, it should resolve in well under 1s
    expect(elapsed).toBeLessThan(1000);
  });
});
