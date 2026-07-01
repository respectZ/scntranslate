import { readFileSync } from "node:fs";
import type { Command } from "commander";
import { extractStrings, serializeStrings } from "../psb/format.js";

export function register(program: Command): void {
  program
    .command("validate <file>")
    .description("Validate structural integrity of a .scn file")
    .action(async (file: string) => {
      try {
        const fileBytes = new Uint8Array(readFileSync(file));
        const extracted = extractStrings(fileBytes);

        // ── Check 1: string count > 0 ─────────────────────────────────
        if (extracted.meta.strCount === 0) {
          console.error("FAIL: No strings found");
          process.exit(1);
        }

        // ── Check 2: header offsets within file bounds ────────────────
        const { header } = extracted;
        const fileLen = fileBytes.length;
        const offsets = [
          header.strOffPos,
          header.strDataPos,
          header.resOffPos,
          header.resLenPos,
          header.resDataPos,
          header.resIndexTree,
        ];

        for (const off of offsets) {
          if (off > fileLen) {
            console.error(
              `FAIL: Header offset ${off} exceeds file length ${fileLen}`,
            );
            process.exit(1);
          }
        }

        // ── Check 3: round-trip smoke test ────────────────────────────
        const serialized = serializeStrings(extracted, extracted.strings);
        const reExtracted = extractStrings(serialized);

        if (reExtracted.meta.strCount !== extracted.meta.strCount) {
          console.error(
            "FAIL: Round-trip mismatch — " +
              `original ${extracted.meta.strCount} vs re-extracted ${reExtracted.meta.strCount}`,
          );
          process.exit(1);
        }

        // ── Success ───────────────────────────────────────────────────
        process.stdout.write(
          `OK: ${extracted.meta.strCount} strings, offsets valid\n`,
        );
        process.exit(0);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`FAIL: ${message}`);
        process.exit(1);
      }
    });
}
