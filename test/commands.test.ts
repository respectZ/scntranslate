import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const FIXTURE = "test/fixtures/extra_01.txt.scn";
const CLI = "node bin/scntranslate";
const TMP = join(tmpdir(), "scntranslate-test-cmds");

function cli(args: string): string {
  return execSync(`${CLI} ${args}`, {
    encoding: "utf-8",
    cwd: process.cwd(),
  });
}

function cliAllowFail(args: string): {
  stdout: string;
  stderr: string;
  status: number;
} {
  try {
    const stdout = execSync(`${CLI} ${args}`, {
      encoding: "utf-8",
      cwd: process.cwd(),
      stdio: "pipe",
    });
    return { stdout, stderr: "", status: 0 };
  } catch (err: any) {
    return {
      stdout: err.stdout?.toString() ?? "",
      stderr: err.stderr?.toString() ?? "",
      status: err.status ?? 1,
    };
  }
}

describe("commands", () => {
  beforeAll(() => {
    if (!existsSync(TMP)) {
      mkdirSync(TMP, { recursive: true });
    }
  });

  afterAll(() => {
    if (existsSync(TMP)) {
      rmSync(TMP, { recursive: true, force: true });
    }
    // Clean up any pack output
    const packOut = "out";
    if (existsSync(packOut)) {
      rmSync(packOut, { recursive: true, force: true });
    }
  });

  // ── extract ─────────────────────────────────────────────────────────

  describe("extract", () => {
    it("outputs valid JSON array with N > 0 from fixture", () => {
      const output = cli(`extract "${FIXTURE}"`);
      let records: unknown[];
      try {
        records = JSON.parse(output);
      } catch {
        // JSON might be after stderr on same stream; try last bracket block
        const match = output.match(/\[[\s\S]*\]/);
        if (!match) throw new Error("No JSON array found in output");
        records = JSON.parse(match[0]);
      }
      expect(Array.isArray(records)).toBe(true);
      expect(records.length).toBeGreaterThan(0);
      const first = records[0] as Record<string, unknown>;
      expect(first).toHaveProperty("id");
      expect(first).toHaveProperty("text");
      expect(typeof first.id).toBe("number");
      expect(typeof first.text).toBe("string");
    });

    it("--no-reorder preserves table order", () => {
      const reordered = cli(`extract "${FIXTURE}"`);
      const noReorder = cli(`extract "${FIXTURE}" --no-reorder`);
      const r = JSON.parse(reordered.match(/\[[\s\S]*\]/)![0]) as Array<{ id: number }>;
      const n = JSON.parse(noReorder.match(/\[[\s\S]*\]/)![0]) as Array<{ id: number }>;
      // --no-reorder: ids should be sequential 0,1,2,...
      expect(n.length).toBe(r.length);
      for (let i = 0; i < n.length; i++) {
        expect(n[i]!.id).toBe(i);
      }
    });

    it("--out writes file with valid JSON", () => {
      const outPath = join(TMP, "extract-out.json");
      if (existsSync(outPath)) unlinkSync(outPath);
      cli(`extract "${FIXTURE}" --out "${outPath}"`);
      expect(existsSync(outPath)).toBe(true);
      const content = readFileSync(outPath, "utf-8");
      const records = JSON.parse(content);
      expect(Array.isArray(records)).toBe(true);
      expect(records.length).toBeGreaterThan(0);
    });
  });

  // ── validate ────────────────────────────────────────────────────────

  describe("validate", () => {
    it("fixture passes with OK", () => {
      const result = cliAllowFail(`validate "${FIXTURE}"`);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("OK");
    });

    it("garbage bytes fail with error", () => {
      const garbagePath = join(TMP, "garbage.bin");
      writeFileSync(garbagePath, Buffer.from("NOT A VALID SCN FILE"));
      const result = cliAllowFail(`validate "${garbagePath}"`);
      expect(result.status).toBe(1);
      expect(result.stdout + result.stderr).toMatch(/FAIL|Error|Unrecognized/i);
    });
  });

  // ── pack ────────────────────────────────────────────────────────────

  describe("pack", () => {
    it("round-trip: extract -> pack -> extract retains same count", () => {
      // 1. Extract to JSON
      const jsonPath = join(TMP, "roundtrip.json");
      cli(`extract "${FIXTURE}" --out "${jsonPath}"`);
      const originalRecords = JSON.parse(readFileSync(jsonPath, "utf-8")) as Array<{ id: number; text: string }>;
      const originalCount = originalRecords.length;

      // 2. Pack back to .scn
      const outScn = join(TMP, "roundtrip.scn");
      cli(`pack "${FIXTURE}" --strings "${jsonPath}" --out "${outScn}"`);
      expect(existsSync(outScn)).toBe(true);

      // 3. Extract from packed file
      const jsonPath2 = join(TMP, "roundtrip2.json");
      cli(`extract "${outScn}" --out "${jsonPath2}"`);
      const packedRecords = JSON.parse(readFileSync(jsonPath2, "utf-8")) as Array<{ id: number; text: string }>;

      // 4. Verify count matches
      expect(packedRecords.length).toBe(originalCount);

      // 5. Verify all texts are preserved
      for (const rec of originalRecords) {
        const match = packedRecords.find((r) => r.id === rec.id);
        expect(match).toBeDefined();
        expect(match!.text).toBe(rec.text);
      }
    });

    it("pack with default output writes to out/ directory", () => {
      const jsonPath = join(TMP, "pack-default.json");
      cli(`extract "${FIXTURE}" --out "${jsonPath}"`);

      const outDir = "out";
      if (existsSync(outDir)) rmSync(outDir, { recursive: true, force: true });

      cli(`pack "${FIXTURE}" --strings "${jsonPath}"`);

      const basename = FIXTURE.replace(/^.*[/\\]/, "");
      const expectedOut = join(outDir, basename);
      expect(existsSync(expectedOut)).toBe(true);

      // Verify it extracts correctly
      const packedJson = join(TMP, "pack-default-verify.json");
      cli(`extract "${expectedOut}" --out "${packedJson}"`);
      const records = JSON.parse(readFileSync(packedJson, "utf-8"));
      expect(Array.isArray(records)).toBe(true);
      expect(records.length).toBeGreaterThan(0);
    });

    it("pack rejects JSON with gaps", () => {
      const jsonPath = join(TMP, "gappy.json");
      // Create a JSON that only has one string but needs many
      writeFileSync(
        jsonPath,
        JSON.stringify([{ id: 0, text: "only one" }], null, 2),
        "utf-8",
      );
      const result = cliAllowFail(
        `pack "${FIXTURE}" --strings "${jsonPath}" --out "${join(TMP, "gappy.scn")}"`,
      );
      expect(result.status).toBe(1);
      expect(result.stdout + result.stderr).toMatch(/gap|empty|slot|cover|string/i);
    });
  });
});
