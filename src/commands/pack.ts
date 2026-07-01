import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  renameSync,
  unlinkSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Command } from "commander";
import { extractStrings, serializeStrings } from "../psb/format.js";

interface StringRecord {
  id: number;
  text: string;
}

export function register(program: Command): void {
  program
    .command("pack <file>")
    .description("Rebuild a .scn file from extracted JSON strings")
    .requiredOption("--strings <path>", "Path to JSON strings file")
    .option("--out <path>", "Output path (default: out/<basename>)")
    .option(
      "--no-reorder",
      "Strings JSON is in table order (skip logical reorder)",
    )
    .action(
      async (
        file: string,
        opts: { strings: string; out?: string; reorder: boolean },
      ) => {
        try {
          // ── 1. Read original file and extract metadata ───────────────
          const fileBytes = new Uint8Array(readFileSync(file));
          const extracted = extractStrings(fileBytes);

          // ── 2. Read strings JSON ────────────────────────────────────
          const jsonText = readFileSync(opts.strings, "utf-8");
          const records: StringRecord[] = JSON.parse(jsonText);
          if (!Array.isArray(records)) {
            throw new Error("Strings file must contain a JSON array");
          }

          // ── 3. Build new string table ───────────────────────────────
          const N = extracted.meta.strCount;
          const newStrings = new Array<string>(N);

          for (const rec of records) {
            const idx = rec.id;
            if (typeof idx !== "number" || idx < 0 || idx >= N) {
              throw new Error(
                `Invalid string id: ${idx} (expected 0..${N - 1})`,
              );
            }
            if (newStrings[idx] !== undefined) {
              throw new Error(`Duplicate string id: ${idx}`);
            }
            newStrings[idx] = rec.text;
          }

          // ── 4. Validate: no gaps ────────────────────────────────────
          for (let i = 0; i < N; i++) {
            if (newStrings[i] === undefined || newStrings[i] === null) {
              throw new Error(
                `String slot ${i} is empty — JSON must cover all ${N} strings`,
              );
            }
          }

          // ── 5. Serialize ────────────────────────────────────────────
          const outputBytes = serializeStrings(extracted, newStrings as string[]);

          // ── 6. Write output ─────────────────────────────────────────
          const outPath =
            opts.out ?? join("out", basename(file));
          const outDir = dirname(outPath);
          mkdirSync(outDir, { recursive: true });

          const tmpPath = outPath + ".tmp";
          try {
            writeFileSync(tmpPath, outputBytes);
            renameSync(tmpPath, outPath);
          } catch (err) {
            // Clean up temp file on error
            try {
              unlinkSync(tmpPath);
            } catch {
              // Ignore cleanup errors
            }
            throw err;
          }

          process.stderr.write(
            `Wrote ${outPath} (${N} strings)\n`,
          );
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.error(message);
          process.exit(1);
        }
      },
    );
}
