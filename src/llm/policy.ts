/**
 * Retry-policy wrapper around LLM batch-translation calls.
 *
 * Orchestrates the cycle: call → validate → retry-or-fallback.
 * Supports two policies:
 *   - `simple-retry`:  throw after exhausting retries.
 *   - `retry-skip-abort`: return `{ skipped: true }` so the caller can
 *     fall back to original text.
 */

import type { ChatMessage, LlmClient } from "./client.js";
import { validateBatchResponse } from "./validator.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Which fallback strategy to use when retries are exhausted. */
export type RetryPolicy = "retry-skip-abort" | "simple-retry";

/** Return type for `translateBatchWithPolicy`. */
export interface PolicyResult {
  /** Successfully validated translations (empty map on skip). */
  translations: Map<number, string>;
  /** Validation / processing errors (empty array on success). */
  errors: string[];
  /** Whether the batch was skipped (only true for `retry-skip-abort`). */
  skipped: boolean;
}

// ---------------------------------------------------------------------------
// Implementation
// ---------------------------------------------------------------------------

/**
 * Translate a batch of text lines via an LLM client with retry logic.
 *
 * @param client       - LLM client with a `chat` method.
 * @param systemPrompt - Base system prompt (augmented with errors on retry).
 * @param userPrompt   - User prompt containing the lines to translate.
 * @param expectedIds  - Ordered array of IDs the response must cover.
 * @param maxRetries   - Maximum number of retries (total attempts = maxRetries + 1).
 * @param policy       - What to do when all attempts are exhausted.
 */
export async function translateBatchWithPolicy(
  client: LlmClient,
  systemPrompt: string,
  userPrompt: string,
  expectedIds: number[],
  maxRetries: number,
  policy: RetryPolicy,
): Promise<PolicyResult> {
  const allErrors: string[] = [];
  const totalAttempts = maxRetries + 1;

  for (let attempt = 0; attempt < totalAttempts; attempt++) {
    // Build the system prompt — include previous errors on retry.
    const effectiveSystem =
      attempt === 0
        ? systemPrompt
        : `${systemPrompt}\n\nYour previous response had errors:\n${allErrors
            .map((e) => `- ${e}`)
            .join("\n")}\nPlease correct these issues.`;

    // Call the LLM.
    const messages: ChatMessage[] = [
      { role: "system", content: effectiveSystem },
      { role: "user", content: userPrompt },
    ];
    const raw = await client.chat(messages);

    // Validate.
    const result = validateBatchResponse(raw, expectedIds);

    if (result.errors.length === 0) {
      // Success — return immediately.
      return { translations: result.translations, errors: [], skipped: false };
    }

    // Collect errors for the next retry's prompt.
    allErrors.length = 0;
    allErrors.push(...result.errors);
  }

  // All attempts exhausted.
  if (policy === "retry-skip-abort") {
    return { translations: new Map(), errors: allErrors, skipped: true };
  }

  // simple-retry — throw.
  throw new Error(
    `Translation failed after ${totalAttempts} attempt(s):\n${allErrors
      .map((e) => `  - ${e}`)
      .join("\n")}`,
  );
}
