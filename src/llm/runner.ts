/**
 * Orchestration core for batch translation with resume support.
 *
 * Flow: cache lookup → CJK skip → markup protect → chunk → concurrent
 * translate → markup restore → per-line cache write → merge + resume.
 *
 * Zero real LLM calls — the `RunOptions.client` is the sole integration point.
 */
import { chunkForBatches } from "./batcher.js";
import { Semaphore } from "./concurrency.js";
import {
  translateBatchWithPolicy,
  type RetryPolicy,
} from "./policy.js";
import type { LlmClient } from "./client.js";
import type { TranslationCache } from "../cache/translation-cache.js";
import type { Glossary } from "../glossary/types.js";
import { buildBatchPrompt } from "../prompt/builder.js";
import { protect, restore } from "../markup/protector.js";

// ---- CJK / kana detection regex (hiragana, katakana, CJK unified ideographs)
const CJK_RE = /[\u3040-\u30ff\u4e00-\u9faf]/;

// ---- Public types -----------------------------------------------------------

export interface StringEntry {
  /** Logical ID carried through the pipeline (maps to SCN line index). */
  id: number;
  /** Raw source text to translate. */
  text: string;
  /** Speaker name, used for cache key disambiguation. */
  speaker?: string;
}

export interface RunOptions {
  client: LlmClient;
  cache: TranslationCache;
  glossary: Glossary | null;
  config: {
    batchSize: number;
    concurrency: number;
    maxRetries: number;
    retryPolicy: RetryPolicy;
    /** When true, ASCII-only strings are passed through verbatim (no LLM). */
    skipIfNoCJK: boolean;
    sourceLang: string;
    targetLang: string;
    model: string;
    systemPromptPath?: string | undefined;
  };
  /** Called after every batch with (completed, total). */
  onProgress?: (done: number, total: number) => void;
}

export interface RunResult {
  /** Translated strings indexed by position in the input array. */
  translated: string[];
  /** Any errors encountered (non-fatal — slots are filled with originals). */
  errors: { id: number; reason: string }[];
}

// ---- Internal helpers -------------------------------------------------------

interface PendingItem {
  /** Index into the output `translated` array. */
  idx: number;
  /** Original logical ID. */
  id: number;
  /** Original source text (before markup protection). */
  text: string;
  speaker: string;
  /** Markup-protected text sent to the LLM. */
  protected: string;
  /** Token → original markup mapping for restoration. */
  tokens: Map<string, string>;
}

// ---- Orchestrator -----------------------------------------------------------

export async function runTranslation(
  strings: StringEntry[],
  opts: RunOptions,
): Promise<RunResult> {
  const { cache, config } = opts;
  const cacheMeta = {
    model: config.model,
    sourceLang: config.sourceLang,
    targetLang: config.targetLang,
  };

  // Pre-allocate result array (same length as input — invariant).
  const result: string[] = new Array(strings.length);
  const errors: { id: number; reason: string }[] = [];

  // ---- 1. Cache lookup ------------------------------------------------------
  const pendingItems: PendingItem[] = [];
  let cachedCount = 0;

  for (let i = 0; i < strings.length; i++) {
    const entry = strings[i]!;
    const speaker = entry.speaker ?? "";
    const cached = cache.get(entry.text, speaker);
    if (cached && cached.translation != null) {
      result[i] = cached.translation;
      cachedCount++;
    } else {
      pendingItems.push({
        idx: i,
        id: entry.id,
        text: entry.text,
        speaker,
        protected: "",
        tokens: new Map(),
      });
    }
  }

  // ---- 2. CJK skip ----------------------------------------------------------
  const toTranslate: PendingItem[] = [];
  let cjkSkipCount = 0;

  for (const item of pendingItems) {
    if (config.skipIfNoCJK && !CJK_RE.test(item.text)) {
      result[item.idx] = item.text;
      cache.set(item.text, item.speaker, item.text, cacheMeta);
      cjkSkipCount++;
    } else {
      toTranslate.push(item);
    }
  }

  // ---- 3. Markup protect ----------------------------------------------------
  for (const item of toTranslate) {
    const { protected: protectedText, tokens } = protect(item.text);
    item.protected = protectedText;
    item.tokens = tokens;
  }

  // ---- 4. Chunk -------------------------------------------------------------
  const batches = chunkForBatches(toTranslate, config.batchSize);
  let completedCount = cachedCount + cjkSkipCount;

  // ---- 5. Concurrent translate ----------------------------------------------
  if (batches.length > 0) {
    const semaphore = new Semaphore(config.concurrency);

    await Promise.all(
      batches.map(async (batch) => {
        await semaphore.acquire();
        try {
          const ids = batch.map((item) => item.id);
          const protectedTexts = batch.map((item) => ({
            id: item.id,
            text: item.protected,
          }));

          const { system, user } = buildBatchPrompt(
            protectedTexts,
            opts.glossary,
            config.sourceLang,
            config.targetLang,
            config.systemPromptPath,
          );

          const policyResult = await translateBatchWithPolicy(
            opts.client,
            system,
            user,
            ids,
            config.maxRetries,
            config.retryPolicy,
          );

          if (policyResult.skipped) {
            // All retries exhausted → fall back to original protected text.
            const reason = policyResult.errors.join("; ");
            for (const item of batch) {
              result[item.idx] = item.protected;
              errors.push({ id: item.id, reason: `Skipped: ${reason}` });
              cache.setError(item.text, item.speaker, cacheMeta);
            }
          } else {
            // Per-line restore + cache write for resume integrity.
            for (const item of batch) {
              const translated = policyResult.translations.get(item.id);
              if (translated !== undefined) {
                const restored = restore(translated, item.tokens);
                result[item.idx] = restored;
                cache.set(item.text, item.speaker, restored, cacheMeta);
              } else {
                result[item.idx] = item.protected;
                errors.push({
                  id: item.id,
                  reason: "Missing translation in batch response",
                });
                cache.setError(item.text, item.speaker, cacheMeta);
              }
            }
          }

          completedCount += batch.length;
          // ---- 6. Progress callback ----
          opts.onProgress?.(completedCount, strings.length);
        } finally {
          semaphore.release();
        }
      }),
    );
  }

  // ---- 7. Merge: fill any remaining undefined slots with original text ------
  for (let i = 0; i < result.length; i++) {
    if (result[i] === undefined) {
      result[i] = strings[i]!.text;
    }
  }

  return { translated: result, errors };
}
