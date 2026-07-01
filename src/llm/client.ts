/**
 * OpenAI-compatible LLM client.
 *
 * Sends chat completion requests to any endpoint that speaks the
 * `/v1/chat/completions` protocol (OpenAI, Ollama, LM Studio, vLLM, etc.).
 *
 * Built on Node 18+ global `fetch` — zero npm dependencies.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface LlmConfig {
  baseURL: string;
  apiKey: string;
  model: string;
  concurrency: number;
  requestTimeoutMs: number;
  maxRetries: number;
  temperature: number;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatOptions {
  maxTokens?: number;
  responseFormat?: { type: "json_object" };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const BASE_DELAY_MS = 1000;
const MAX_DELAY_MS = 30000;

function isNetworkError(err: unknown): boolean {
  // TypeError is thrown for connection refused, DNS failure, etc.
  // AbortError / TimeoutError set by AbortSignal.timeout()
  if (err instanceof TypeError) return true;
  if (
    err instanceof DOMException &&
    (err.name === "AbortError" || err.name === "TimeoutError")
  )
    return true;
  // Fallback: duck-type check for objects with name === 'AbortError'
  if (
    err instanceof Error &&
    (err.name === "AbortError" || err.name === "TimeoutError")
  )
    return true;
  return false;
}

function backoff(attempt: number): number {
  const base = BASE_DELAY_MS * Math.pow(2, attempt);
  const jitter = 0.8 + 0.4 * Math.random(); // 0.8 – 1.2
  return Math.min(base * jitter, MAX_DELAY_MS);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------------------
// LlmClient
// ---------------------------------------------------------------------------

export class LlmClient {
  private readonly config: LlmConfig;

  constructor(config: LlmConfig) {
    this.config = config;
  }

  /**
   * Send a chat completion request.
   *
   * Automatically retries on network errors, HTTP 429 (rate-limit), and
   * HTTP 5xx with exponential backoff + jitter.  Other 4xx errors are
   * thrown immediately.
   */
  async chat(messages: ChatMessage[], opts?: ChatOptions): Promise<string> {
    const { baseURL, apiKey, model, temperature, requestTimeoutMs, maxRetries } =
      this.config;

    const url = `${baseURL}/chat/completions`;
    const body = JSON.stringify({
      model,
      messages,
      temperature,
      max_tokens: opts?.maxTokens,
      response_format: opts?.responseFormat,
    });

    let lastError: unknown;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const response = await fetch(url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body,
          signal: AbortSignal.timeout(requestTimeoutMs),
        });

        // 2xx → success
        if (response.ok) {
          const data = (await response.json()) as {
            choices: Array<{ message: { content: string } }>;
          };
          const content = data.choices[0]?.message?.content;
          if (content == null) {
            throw new Error(
              `LLM response missing choices[0].message.content. Body: ${JSON.stringify(data)}`
            );
          }
          return content;
        }

        // 4xx (except 429) → no retry
        if (
          response.status >= 400 &&
          response.status < 500 &&
          response.status !== 429
        ) {
          const errText = await response.text().catch(() => "");
          throw new Error(
            `LLM API error ${response.status}: ${errText.slice(0, 500)}`
          );
        }

        // 429 or 5xx → retryable
        const errBody = await response.text().catch(() => "");
        lastError = new Error(
          `LLM API error ${response.status}: ${errBody.slice(0, 500)}`
        );

        // On 429, honour Retry-After header (seconds)
        if (response.status === 429) {
          const retryAfter = response.headers.get("Retry-After");
          if (retryAfter != null) {
            const seconds = parseFloat(retryAfter);
            if (!Number.isNaN(seconds) && seconds > 0) {
              await sleep(seconds * 1000);
              continue; // skip the jittered backoff below
            }
          }
        }
      } catch (err: unknown) {
        // Network-level error (TypeError, AbortError, TimeoutError)
        if (isNetworkError(err)) {
          lastError = err;
        } else {
          // Not retryable — re-throw immediately
          throw err;
        }
      }

      // Don't sleep after the final attempt
      if (attempt < maxRetries) {
        await sleep(backoff(attempt));
      }
    }

    // All attempts exhausted
    throw lastError instanceof Error
      ? lastError
      : new Error(String(lastError));
  }
}
