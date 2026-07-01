import { readFileSync, mkdirSync, writeFileSync, renameSync, rmSync } from "node:fs";
import { resolve, join, basename, dirname } from "node:path";
import type { Command } from "commander";
import { loadConfig } from "../config/loader.js";
import { TranslationCache } from "../cache/translation-cache.js";
import { extractStrings, serializeStrings } from "../psb/format.js";
import { reorderToLogical, applyLogicalOrder } from "../psb/analyzer.js";
import { LlmClient } from "../llm/client.js";
import { runTranslation, type StringEntry } from "../llm/runner.js";
import { loadGlossary } from "../glossary/loader.js";

export function register(program: Command): void {
  program
    .command("translate <file>")
    .description("Translate strings in a .scn file via LLM")
    .option("--config <path>", "Path to config.yaml")
    .option("--no-reorder", "Skip logical (narrative) reordering")
    .option("--out <path>", "Output file path (default: out/<basename>)")
    .option("--cache-dir <path>", "Override cache directory from config")
    .action(async (file: string, opts: {
      config?: string;
      reorder: boolean;
      out?: string;
      cacheDir?: string;
    }) => {
      let cache: TranslationCache | null = null;

      // ── SIGINT handler ─────────────────────────────────────────────
      process.on("SIGINT", () => {
        process.stderr.write("\nInterrupted — cache saved, resume by re-running\n");
        if (cache) cache.close();
        process.exit(1);
      });

      try {
        // ── 1. Load config ───────────────────────────────────────────
        const config = loadConfig(opts.config);
        if (opts.cacheDir) {
          config.paths.cacheDir = opts.cacheDir;
        }

        // ── 2. Open cache ────────────────────────────────────────────
        mkdirSync(config.paths.cacheDir, { recursive: true });
        const dbPath = join(config.paths.cacheDir, "cache.sqlite");
        cache = new TranslationCache(dbPath);
        const cacheHandle = cache; // TS narrowing for closure capture

        // ── 3. Read file ─────────────────────────────────────────────
        const buffer = readFileSync(file);
        const fileBytes = new Uint8Array(buffer);

        // ── 4. Extract strings ───────────────────────────────────────
        const extract = extractStrings(fileBytes);

        // ── 5. Reorder (unless --no-reorder) ─────────────────────────
        let texts: string[];
        let indexMap: number[] | null = null;

        if (opts.reorder) {
          const reordered = reorderToLogical(extract);
          texts = reordered.logical;
          indexMap = reordered.indexMap;
        } else {
          texts = extract.strings;
        }

        // ── 6. Build StringEntry[] ──────────────────────────────────
        const entries: StringEntry[] = texts.map((text, i) => ({
          id: i,
          text,
          speaker: "",
        }));

        // ── 7. Create LlmClient ─────────────────────────────────────
        const client = new LlmClient(config.llm);

        // ── 8. Load glossary ────────────────────────────────────────
        const glossary = loadGlossary(config.glossary.file);

        // ── Cache counter for progress ──────────────────────────────
        const initialStatus = cache.countByStatus();
        let cachedCount = initialStatus.done;
        const totalStr = entries.length;

        // ── 9. Run translation ──────────────────────────────────────
        const result = await runTranslation(entries, {
          client,
          cache,
          glossary,
          config: {
            batchSize: config.translation.batchSize,
            concurrency: config.llm.concurrency,
            maxRetries: config.llm.maxRetries,
            retryPolicy: config.translation.retryPolicy,
            skipIfNoCJK: config.translation.skipIfNoCJK,
            sourceLang: config.translation.source,
            targetLang: config.translation.target,
            model: config.llm.model,
            systemPromptPath: config.prompts.systemFile,
          },
          onProgress: (done: number, _total: number) => {
            const currentStatus = cacheHandle.countByStatus();
            cachedCount = currentStatus.done;
            process.stderr.write(
              `\rTranslated ${done}/${totalStr} (${cachedCount} cached)`,
            );
          },
        });

        // Clear progress line
        process.stderr.write("\n");

        // ── 10. Apply logical order ───────────────────────────────────
        let tableOrderTranslated: string[];
        if (opts.reorder) {
          tableOrderTranslated = applyLogicalOrder(extract, result.translated);
        } else {
          tableOrderTranslated = result.translated;
        }

        // ── 11. Serialize ─────────────────────────────────────────────
        const outputBytes = serializeStrings(extract, tableOrderTranslated);

        // ── 12. Write output ──────────────────────────────────────────
        const outPath = opts.out
          ?? join(config.paths.outputDir, basename(file));
        mkdirSync(dirname(outPath), { recursive: true });

        // Atomic write: temp file + rename
        const tmpPath = outPath + ".tmp";
        writeFileSync(tmpPath, outputBytes);
        rmSync(outPath, { force: true });
        renameSync(tmpPath, outPath);

        // ── 13. Print summary ─────────────────────────────────────────
        const finalStatus = cache.countByStatus();
        const newlyTranslated = finalStatus.done - initialStatus.done;
        const errorIds = result.errors.map((e) => `#${e.id}`).join(", ");

        process.stderr.write(
          `Wrote ${outPath} (${extract.meta.strCount} strings, ${newlyTranslated} newly translated, ${result.errors.length} errors${result.errors.length > 0 ? ", " + errorIds : ""})\n`,
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        process.stderr.write(message + "\n");
        process.exit(1);
      } finally {
        // ── 14. Cleanup ──────────────────────────────────────────────
        if (cache) cache.close();
      }
    });
}
