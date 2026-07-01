import { readFileSync, writeFileSync } from "node:fs";
import type { Command } from "commander";
import { extractStrings } from "../psb/format.js";
import { reorderToLogical } from "../psb/analyzer.js";

export function register(program: Command): void {
  program
    .command("extract <file>")
    .description("Extract strings from a .scn file to JSON")
    .option("--out <path>", "Write JSON to file instead of stdout")
    .option("--no-reorder", "Keep strings in table order (skip logical reorder)")
    .action(async (file: string, opts: { out?: string; reorder: boolean }) => {
      try {
        const fileBytes = new Uint8Array(readFileSync(file));
        const extracted = extractStrings(fileBytes);

        let ids: number[];
        let texts: string[];

        if (opts.reorder) {
          // Default: reorder to logical (narrative) order
          const { logical, indexMap } = reorderToLogical(extracted);
          texts = logical;
          ids = indexMap;
        } else {
          // --no-reorder: keep table order
          texts = extracted.strings;
          ids = texts.map((_, i) => i);
        }

        const records = texts.map((text, i) => ({
          id: ids[i]!,
          text,
        }));

        const json = JSON.stringify(records, null, 2);

        if (opts.out) {
          writeFileSync(opts.out, json, "utf-8");
        } else {
          process.stdout.write(json + "\n");
        }

        process.stderr.write(
          `Extracted ${records.length} strings from ${file}\n`,
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error(message);
        process.exit(1);
      }
    });
}
