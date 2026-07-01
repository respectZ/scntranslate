/**
 * LLM batch-response validator — parses, validates shape, checks ID coverage,
 * and verifies placeholder (`\uE000`) integrity.
 *
 * This module is intentionally pure: it never throws and never touches the
 * network.  All errors are collected in the returned `errors` array so
 * callers (e.g. `policy.ts`) can decide how to handle them.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ValidationResult {
  /** Successfully parsed translations keyed by their numeric ID. */
  translations: Map<number, string>;
  /** Human-readable diagnostic messages (empty array = all good). */
  errors: string[];
}

/** Shape of a single entry inside `translations` / `lines` array. */
interface TranslationEntry {
  id: number;
  text: string;
}

// ---------------------------------------------------------------------------
// Public utilities
// ---------------------------------------------------------------------------

/** Count occurrences of the `\\uE000` placeholder character in `text`. */
export function countPlaceholders(text: string): number {
  let count = 0;
  for (const ch of text) {
    if (ch === "\uE000") count++;
  }
  return count;
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Strip markdown code-fence wrapping and trim surrounding prose so we are
 * left with the plain JSON payload.
 */
function unwrapContent(raw: string): string {
  // Try to match a code-fence block: ``` [lang] \n content \n ```
  const fenceRe = /```(?:\w+)?\n?([\s\S]*?)\n?```/;
  const match = raw.match(fenceRe);
  if (match?.[1]) {
    return match[1].trim();
  }

  // No fence found — try to locate the outermost JSON object/array.
  const firstBrace = raw.indexOf("{");
  const lastBrace = raw.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return raw.slice(firstBrace, lastBrace + 1).trim();
  }

  // Nothing to extract; return trimmed raw content for the JSON parser to
  // reject with a useful error.
  return raw.trim();
}

/** Guard: narrow `unknown` → `TranslationEntry`. */
function isTranslationEntry(v: unknown): v is TranslationEntry {
  return (
    v !== null &&
    typeof v === "object" &&
    typeof (v as Record<string, unknown>).id === "number" &&
    typeof (v as Record<string, unknown>).text === "string"
  );
}

// ---------------------------------------------------------------------------
// Core validator
// ---------------------------------------------------------------------------

/**
 * Parse + validate an LLM batch-translation response.
 *
 * Steps (in order):
 *  1. **Code-fence unwrapping** — strip ``` fences and trim prose.
 *  2. **JSON parse** — on failure returns a parse error.
 *  3. **Shape check** — accepts `{ translations: […] }` or `{ lines: […] }`.
 *  4. **ID match** — every `expectedIds` entry must have a translation and
 *     no extra IDs may appear (Metis guardrail).
 *  5. **Placeholder integrity** — when `expectedPlaceholderCounts` is
 *     provided, verifies that each translated text contains the expected
 *     number of `\\uE000` characters.
 *
 * **This function never throws.**  Failures are reported in the `errors`
 * array.
 */
export function validateBatchResponse(
  rawContent: string,
  expectedIds: number[],
  expectedPlaceholderCounts?: Map<number, number>,
): ValidationResult {
  const errors: string[] = [];
  const translations = new Map<number, string>();

  // ---- 1. Unwrap code fences ------------------------------------------------

  const cleaned = unwrapContent(rawContent);

  // ---- 2. Parse JSON --------------------------------------------------------

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (e: unknown) {
    errors.push(
      `Failed to parse JSON response: ${
        e instanceof Error ? e.message : String(e)
      }`,
    );
    return { translations, errors };
  }

  // ---- 3. Validate shape ----------------------------------------------------

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    errors.push(
      'Invalid response shape: expected an object containing a "translations" or "lines" array',
    );
    return { translations, errors };
  }

  const obj = parsed as Record<string, unknown>;
  const entriesRaw: unknown[] | undefined = Array.isArray(obj.translations)
    ? (obj.translations as unknown[])
    : Array.isArray(obj.lines)
      ? (obj.lines as unknown[])
      : undefined;

  if (!entriesRaw) {
    errors.push(
      'Response must contain a "translations" or "lines" array property',
    );
    return { translations, errors };
  }

  // ---- 4. Extract entries ---------------------------------------------------

  const responseIds = new Set<number>();

  for (const entry of entriesRaw) {
    if (!isTranslationEntry(entry)) continue;
    translations.set(entry.id, entry.text);
    responseIds.add(entry.id);
  }

  // ---- 5. ID coverage (Metis guardrail) -------------------------------------

  const expectedSet = new Set(expectedIds);

  for (const id of expectedIds) {
    if (!responseIds.has(id)) {
      errors.push(`Missing translation for ID ${id}`);
    }
  }

  for (const id of responseIds) {
    if (!expectedSet.has(id)) {
      errors.push(`Unexpected ID ${id} in response`);
    }
  }

  // ---- 6. Placeholder integrity ---------------------------------------------

  if (expectedPlaceholderCounts) {
    for (const [id, expectedCount] of expectedPlaceholderCounts) {
      const text = translations.get(id);
      if (text !== undefined) {
        const actualCount = countPlaceholders(text);
        if (actualCount !== expectedCount) {
          errors.push(
            `Placeholder count mismatch for ID ${id}: expected ${expectedCount}, got ${actualCount}`,
          );
        }
      }
    }
  }

  return { translations, errors };
}
