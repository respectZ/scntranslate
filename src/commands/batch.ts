import {
  readFileSync,
  readdirSync,
  mkdirSync,
  writeFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { resolve, join, relative, dirname, extname } from "node:path";
import type { Command } from "commander";
import { loadConfig } from "../config/loader.js";
import { TranslationCache } from "../cache/translation-cache.js";
import { extractStrings, serializeStrings } from "../psb/format.js";
import { reorderToLogical, applyLogicalOrder } from "../psb/analyzer.js";
import { LlmClient } from "../llm/client.js";
import { runTranslation, type StringEntry } from "../llm/runner.js";
import { loadGlossary } from "../glossary/loader.js";

// ---------------------------------------------------------------------------
// Per-file pipeline (extracted to reduce duplication)
// ---------------------------------------------------------------------------

interface FileResult {
  relPath: string;
  strCount: number;
  newlyTranslated: number;
  errorCount: number;
  errors: { id: number; reason: string }[];
}

async function processOneFile(
  filePath: string,
  relPath: string,
  outPath: string,
  cache: TranslationCache,
  client: LlmClient,
  glossary: ReturnType<typeof loadGlossary>,
  opts: {
    reorder: boolean;
    batchSize: number;
    concurrency: number;
    maxRetries: number;
    retryPolicy: "simple-retry" | "retry-skip-abort";
    skipIfNoCJK: boolean;
    sourceLang: string;
    targetLang: string;
    model: string;
    systemPromptPath?: string | undefined;
  },
): Promise<FileResult> {
  // Read file
  const buffer = readFileSync(filePath);
  const fileBytes = new Uint8Array(buffer);

  // Extract strings
  const extract = extractStrings(fileBytes);

  // Reorder (unless --no-reorder)
  let texts: string[];
  let indexMap: number[] | null = null;

  if (opts.reorder) {
    const reordered = reorderToLogical(extract);
    texts = reordered.logical;
    indexMap = reordered.indexMap;
  } else {
    texts = extract.strings;
  }

  // Build StringEntry[]
  const entries: StringEntry[] = texts.map((text, i) => ({
    id: i,
    text,
    speaker: "",
  }));

  // Cache counter for progress
  const initialStatus = cache.countByStatus();
  const totalStr = entries.length;

  // Run translation
  const result = await runTranslation(entries, {
    client,
    cache,
    glossary,
    config: {
      batchSize: opts.batchSize,
      concurrency: opts.concurrency,
      maxRetries: opts.maxRetries,
      retryPolicy: opts.retryPolicy,
      skipIfNoCJK: opts.skipIfNoCJK,
      sourceLang: opts.sourceLang,
      targetLang: opts.targetLang,
      model: opts.model,
      ...(opts.systemPromptPath
        ? { systemPromptPath: opts.systemPromptPath }
        : {}),
    },
    onProgress: (done: number, _total: number) => {
      // Progress is printed per-file by the caller after each file
      // so we suppress per-batch output here to keep the terminal clean
    },
  });

  // Apply logical order
  let tableOrderTranslated: string[];
  if (opts.reorder) {
    tableOrderTranslated = applyLogicalOrder(extract, result.translated);
  } else {
    tableOrderTranslated = result.translated;
  }

  // Serialize
  const outputBytes = serializeStrings(extract, tableOrderTranslated);

  // Atomic write
  mkdirSync(dirname(outPath), { recursive: true });
  const tmpPath = outPath + ".tmp";
  writeFileSync(tmpPath, outputBytes);
  rmSync(outPath, { force: true });
  renameSync(tmpPath, outPath);

  // Calculate stats for this file
  const finalStatus = cache.countByStatus();
  const newlyTranslated = finalStatus.done - initialStatus.done;

  return {
    relPath,
    strCount: extract.meta.strCount,
    newlyTranslated,
    errorCount: result.errors.length,
    errors: result.errors,
  };
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

export function register(program: Command): void {
  program
    .command("batch <dir>")
    .description(
      "Translate all .scn/.scm files under a directory via LLM",
    )
    .option("--config <path>", "Path to config.yaml")
    .option("--no-reorder", "Skip logical (narrative) reordering")
    .option("--out <path>", "Output directory (default: <dir> -> config outputDir)")
    .option("--cache-dir <path>", "Override cache directory from config")
    .action(
      async (
        dir: string,
        opts: {
          config?: string;
          reorder: boolean;
          out?: string;
          cacheDir?: string;
        },
      ) => {
        let cache: TranslationCache | null = null;

        // ── SIGINT handler ─────────────────────────────────────────────
        process.on("SIGINT", () => {
          process.stderr.write(
            "\nInterrupted — cache saved, resume by re-running\n",
          );
          if (cache) cache.close();
          process.exit(1);
        });

        try {
          // ── 1. Load config ───────────────────────────────────────────
          const config = loadConfig(opts.config);
          if (opts.cacheDir) {
            config.paths.cacheDir = opts.cacheDir;
          }

          // ── 2. Open shared cache ─────────────────────────────────────
          mkdirSync(config.paths.cacheDir, { recursive: true });
          const dbPath = join(config.paths.cacheDir, "cache.sqlite");
          cache = new TranslationCache(dbPath);

          // ── 3. Create LlmClient ─────────────────────────────────────
          const client = new LlmClient(config.llm);

          // ── 4. Load glossary ────────────────────────────────────────
          const glossary = loadGlossary(config.glossary.file);

          // ── 5. Recursive walk: collect .scn/.scm files ───────────────
          const absDir = resolve(dir);
          const entries = readdirSync(absDir, {
            recursive: true,
            withFileTypes: true,
          });

          const outDir = opts.out ?? config.paths.outputDir;

          // Filter: skip hidden, skip symlinks, only .scn/.scm
          const files: Array<{ absPath: string; relPath: string; outPath: string }> = [];

          for (const dirent of entries) {
            // Skip hidden files/directories (name starts with ".")
            const name = dirent.name;
            if (name.startsWith(".")) continue;

            // Check if any parent segment is hidden (the recursive readdirSync
            // returns entries with parentPath, so we check the full relative path)
            const parentPath = dirent.parentPath ?? absDir;
            const fullRel = relative(absDir, join(parentPath, name));
            if (fullRel.split(/[\\/]/).some((seg) => seg.startsWith("."))) {
              continue;
            }

            // Skip symlinks
            if (dirent.isSymbolicLink()) continue;

            // Skip directories — only process files
            if (dirent.isDirectory()) continue;

            // Only .scn and .scm extensions
            const ext = extname(name).toLowerCase();
            if (ext !== ".scn" && ext !== ".scm") continue;

            const absPath = join(parentPath, name);
            const relPath = fullRel;
            const outPath = join(outDir, relPath);

            files.push({ absPath, relPath, outPath });
          }

          // ── 6. Sort alphabetically ───────────────────────────────────
          files.sort((a, b) => a.relPath.localeCompare(b.relPath));

          if (files.length === 0) {
            process.stderr.write(
              `No .scn/.scm files found under ${absDir}\n`,
            );
            return;
          }

          // ── 7. Process sequentially ──────────────────────────────────
          const N = files.length;
          let totalStrings = 0;
          let totalNewlyTranslated = 0;
          let totalErrors = 0;
          let errorFiles = 0;

          for (let i = 0; i < files.length; i++) {
            const file = files[i]!;
            const initialCacheTotal = cache.countByStatus().done;

            const result = await processOneFile(
              file.absPath,
              file.relPath,
              file.outPath,
              cache,
              client,
              glossary,
              {
                reorder: opts.reorder,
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
            );

            // Per-file line
            totalStrings += result.strCount;
            totalNewlyTranslated += result.newlyTranslated;
            totalErrors += result.errorCount;
            if (result.errorCount > 0) errorFiles++;
            const errorDetail =
              result.errorCount > 0
                ? ` (IDs: ${result.errors.map((e) => `#${e.id}`).join(", ")})`
                : "";

            process.stderr.write(
              `[${i + 1}/${N}] ${result.relPath} — ${result.strCount} strings, ${result.newlyTranslated} newly translated, ${result.errorCount} errors${errorDetail}\n`,
            );
          }

          // ── 8. Summary ───────────────────────────────────────────────
          process.stderr.write(
            `Processed ${N} files, ${totalStrings} total strings, ${totalNewlyTranslated} newly translated, ${totalErrors} errors across ${errorFiles} files.\n`,
          );
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          process.stderr.write(message + "\n");
          process.exit(1);
        } finally {
          // ── 9. Cleanup ───────────────────────────────────────────────
          if (cache) cache.close();
        }
      },
    );
}
