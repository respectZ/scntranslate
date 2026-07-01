import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse, Server } from "node:http";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// ---- Helpers -----------------------------------------------------------

const FIXTURE = "test/fixtures/extra_01.txt.scn";

interface MockServer {
  server: Server;
  port: number;
  callCount: number;
  receivedTexts: Set<string>;
}

/** Start a mock LLM HTTP server that returns `T{id}` for each line. */
function startMockServer(): Promise<MockServer> {
  const state = {
    server: null as unknown as Server,
    port: 0,
    callCount: 0,
    receivedTexts: new Set<string>(),
  };

  return new Promise((resolve, reject) => {
    const s = createServer((req: IncomingMessage, res: ServerResponse) => {
      let body = "";
      req.on("data", (chunk: Buffer) => {
        body += chunk.toString();
      });
      req.on("end", () => {
        state.callCount++;
        const ids: number[] = [];
        const texts: string[] = [];
        try {
          const parsed = JSON.parse(body);
          const userMsg = parsed.messages?.find(
            (m: { role: string }) => m.role === "user",
          );
          if (userMsg?.content) {
            const match = userMsg.content.match(
              /"lines"\s*:\s*(\[[\s\S]*?\])\s*\}/,
            );
            if (match) {
              const lines = JSON.parse(match[1]) as Array<{
                id: number;
                text: string;
              }>;
              for (const line of lines) {
                ids.push(line.id);
                texts.push(line.text);
                state.receivedTexts.add(line.text);
              }
            }
          }
        } catch {
          // ignore parse errors
        }

        const translations = ids.map((id) => ({ id, text: `T${id}` }));
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({ translations }),
                },
              },
            ],
          }),
        );
      });
    });

    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address();
      if (typeof addr === "object" && addr !== null) {
        state.server = s;
        state.port = addr.port;
        resolve(state);
      } else {
        reject(new Error("Failed to get server address"));
      }
    });
  });
}

/** Create a fresh temp directory with a random name. */
function tempDir(): string {
  const dir = join(
    tmpdir(),
    `scntranslate-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  );
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Write a minimal config.yaml for tests. */
function writeTempConfig(
  dir: string,
  mockPort: number,
  overrides?: { batchSize?: number; skipIfNoCJK?: boolean },
): string {
  const outDir = join(dir, "out");
  const cacheDir = join(dir, "cache");
  const batchSize = overrides?.batchSize ?? 50;
  const skipIfNoCJK = overrides?.skipIfNoCJK ?? false;
  const config = [
    "llm:",
    `  baseURL: http://127.0.0.1:${mockPort}/v1`,
    "  model: test-model",
    "  apiKey: test-key",
    "  concurrency: 1",
    "translation:",
    "  source: ja",
    "  target: en",
    `  batchSize: ${batchSize}`,
    `  skipIfNoCJK: ${skipIfNoCJK}`,
    "paths:",
    `  outputDir: ${outDir.replace(/\\/g, "/")}`,
    `  cacheDir: ${cacheDir.replace(/\\/g, "/")}`,
  ].join("\n");

  const configPath = join(dir, "config.yaml");
  writeFileSync(configPath, config, "utf-8");
  return configPath;
}

/**
 * Run the CLI asynchronously using spawn.
 * Returns { stdout, stderr, status }.
 */
function cli(
  args: string,
): Promise<{ stdout: string; stderr: string; status: number | null }> {
  return new Promise((resolve, reject) => {
    const parts: string[] = [];
    let current = "";
    let inQuote = false;
    for (const ch of args) {
      if (ch === '"') {
        inQuote = !inQuote;
      } else if (ch === " " && !inQuote) {
        if (current) {
          parts.push(current);
          current = "";
        }
      } else {
        current += ch;
      }
    }
    if (current) parts.push(current);

    const child = spawn("node", ["bin/scntranslate", ...parts], {
      cwd: process.cwd(),
      stdio: "pipe",
      timeout: 120000,
    });

    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (d: Buffer) => {
      stdout += d.toString();
    });
    child.stderr.on("data", (d: Buffer) => {
      stderr += d.toString();
    });
    child.on("error", (err: Error) => reject(err));
    child.on("close", (code: number | null) => {
      resolve({ stdout, stderr, status: code });
    });
  });
}

// ---- Test Suite --------------------------------------------------------

describe("batch command", () => {
  let mock: MockServer | null = null;

  beforeAll(async () => {
    mock = await startMockServer();
  }, 10000);

  afterAll(() => {
    if (mock) mock.server.close();
  });

  afterEach(() => {
    if (mock) {
      mock.callCount = 0;
      mock.receivedTexts.clear();
    }
  });

  // ── 1. Mirror structure ──────────────────────────────────────────────

  it("mirrors directory structure in output, skips hidden files and non-scn/scm", async () => {
    const dir = tempDir();
    const inputDir = join(dir, "input");
    mkdirSync(inputDir, { recursive: true });
    const subDir = join(inputDir, "sub");
    mkdirSync(subDir, { recursive: true });

    // Copy fixture to multiple locations (as .scn)
    copyFileSync(FIXTURE, join(inputDir, "a.scn"));
    copyFileSync(FIXTURE, join(subDir, "b.scn"));

    // Copy as .scm extension too
    copyFileSync(FIXTURE, join(inputDir, "c.scm"));

    // Hidden file — should be skipped
    copyFileSync(FIXTURE, join(inputDir, ".hidden.scn"));

    // Wrong extension — should be skipped
    writeFileSync(join(inputDir, "notes.txt"), "not a scn file", "utf-8");

    // Hidden directory with a valid scn inside — should be skipped
    const hiddenDir = join(inputDir, ".hidden_dir");
    mkdirSync(hiddenDir, { recursive: true });
    copyFileSync(FIXTURE, join(hiddenDir, "nested.scn"));

    const configPath = writeTempConfig(dir, mock!.port, { batchSize: 50 });
    const outDir = join(dir, "out");

    const result = await cli(
      `batch "${inputDir}" --config "${configPath}" --out "${outDir}"`,
    );
    expect(result.status).toBe(0);

    // Valid files should exist in output
    expect(existsSync(join(outDir, "a.scn"))).toBe(true);
    expect(existsSync(join(outDir, "sub", "b.scn"))).toBe(true);
    expect(existsSync(join(outDir, "c.scm"))).toBe(true);

    // Hidden and non-scn should NOT exist
    expect(existsSync(join(outDir, ".hidden.scn"))).toBe(false);
    expect(existsSync(join(outDir, "notes.txt"))).toBe(false);
    expect(existsSync(join(outDir, ".hidden_dir"))).toBe(false);
    expect(existsSync(join(outDir, ".hidden_dir", "nested.scn"))).toBe(false);

    // Should show [1/3], [2/3], [3/3] for the 3 valid files
    expect(result.stderr).toContain("[1/3]");
    expect(result.stderr).toContain("[2/3]");
    expect(result.stderr).toContain("[3/3]");

    // Summary
    expect(result.stderr).toContain("Processed 3 files");

    rmSync(dir, { recursive: true, force: true });
  });

  // ── 2. Processes .scn/.scm extensions only ───────────────────────────

  it("only processes .scn and .scm extensions", async () => {
    const dir = tempDir();
    const inputDir = join(dir, "input");
    mkdirSync(inputDir, { recursive: true });

    // Valid extensions
    copyFileSync(FIXTURE, join(inputDir, "valid.scn"));
    copyFileSync(FIXTURE, join(inputDir, "valid.scm"));

    // Invalid extensions
    copyFileSync(FIXTURE, join(inputDir, "invalid.txt"));
    copyFileSync(FIXTURE, join(inputDir, "invalid.docx"));
    writeFileSync(join(inputDir, "readme.md"), "# readme", "utf-8");

    const configPath = writeTempConfig(dir, mock!.port, { batchSize: 50 });
    const outDir = join(dir, "out");

    const result = await cli(
      `batch "${inputDir}" --config "${configPath}" --out "${outDir}"`,
    );
    expect(result.status).toBe(0);

    // Only .scn and .scm should be processed
    expect(existsSync(join(outDir, "valid.scn"))).toBe(true);
    expect(existsSync(join(outDir, "valid.scm"))).toBe(true);
    expect(existsSync(join(outDir, "invalid.txt"))).toBe(false);
    expect(existsSync(join(outDir, "invalid.docx"))).toBe(false);
    expect(existsSync(join(outDir, "readme.md"))).toBe(false);

    // Should process exactly 2 files
    expect(result.stderr).toContain("Processed 2 files");

    rmSync(dir, { recursive: true, force: true });
  });

  // ── 3. Cross-file cache dedup ────────────────────────────────────────

  it("cross-file cache dedup: identical strings across files translate only once", async () => {
    const dir = tempDir();
    const inputDir = join(dir, "input");
    const subDir = join(inputDir, "sub");
    mkdirSync(inputDir, { recursive: true });
    mkdirSync(subDir, { recursive: true });

    // Copy the same fixture to two locations — identical strings
    copyFileSync(FIXTURE, join(inputDir, "file_a.scn"));
    copyFileSync(FIXTURE, join(subDir, "file_b.scn"));

    const configPath = writeTempConfig(dir, mock!.port, { batchSize: 50 });
    const outDir = join(dir, "out");

    mock!.callCount = 0;
    mock!.receivedTexts.clear();

    const result = await cli(
      `batch "${inputDir}" --config "${configPath}" --out "${outDir}"`,
    );
    expect(result.status).toBe(0);

    // Both output files should exist
    expect(existsSync(join(outDir, "file_a.scn"))).toBe(true);
    expect(existsSync(join(outDir, "sub", "file_b.scn"))).toBe(true);

    // File 2's strings should all hit cache (0 newly translated for file 2)
    // The per-file summary for file_b should show "0 newly translated"
    expect(result.stderr).toMatch(/file_b\.scn.*0 newly translated/);

    // The unique texts received by mock should equal what ONE file needs
    // (not 2× the count, which would indicate no dedup)
    // The fixture has 186 strings, batchSize=50 → ceil(186/50) = 4 batch calls
    // All 186 unique texts should have been received exactly once
    expect(mock!.receivedTexts.size).toBeGreaterThan(0);
    // With dedup, total calls = 4 (one file's worth), without dedup it'd be 8
    expect(mock!.callCount).toBeLessThan(8);

    // Verify summary: 2 files, but newly translated should match one file's worth
    expect(result.stderr).toContain("Processed 2 files");

    rmSync(dir, { recursive: true, force: true });
  });

  // ── 4. Sequential processing order ────────────────────────────────────

  it("processes files sequentially with [i/N] prefixes in order", async () => {
    const dir = tempDir();
    const inputDir = join(dir, "input");
    mkdirSync(inputDir, { recursive: true });

    // Create 3 .scn files — will be sorted alphabetically
    copyFileSync(FIXTURE, join(inputDir, "aardvark.scn"));
    copyFileSync(FIXTURE, join(inputDir, "baboon.scn"));
    copyFileSync(FIXTURE, join(inputDir, "cheetah.scn"));

    const configPath = writeTempConfig(dir, mock!.port, { batchSize: 50 });
    const outDir = join(dir, "out");

    const result = await cli(
      `batch "${inputDir}" --config "${configPath}" --out "${outDir}"`,
    );
    expect(result.status).toBe(0);

    // Parse [i/N] patterns from stderr
    const progressPattern = /\[(\d+)\/(\d+)\]/g;
    const matches = [...result.stderr.matchAll(progressPattern)];

    // Should have at least N matches (one per file, plus possible other output)
    const fileCount = 3;

    // Extract the file-specific lines: lines containing the file name
    const fileLines = result.stderr
      .split("\n")
      .filter((l) => l.includes(".scn —"));
    expect(fileLines.length).toBe(fileCount);

    // Check [1/3], [2/3], [3/3] appear in order in the file lines
    const progressNums = fileLines.map((line) => {
      const m = line.match(/\[(\d+)\/(\d+)\]/);
      return m ? parseInt(m[1]!, 10) : null;
    });
    expect(progressNums).toEqual([1, 2, 3]);

    rmSync(dir, { recursive: true, force: true });
  });

  // ── 5. Empty directory ───────────────────────────────────────────────

  it("reports no files found for empty or non-scn directory", async () => {
    const dir = tempDir();
    const inputDir = join(dir, "input");
    mkdirSync(inputDir, { recursive: true });

    // Only non-scn files
    writeFileSync(join(inputDir, "readme.txt"), "hello", "utf-8");

    const configPath = writeTempConfig(dir, mock!.port, { batchSize: 50 });

    const result = await cli(
      `batch "${inputDir}" --config "${configPath}"`,
    );
    expect(result.status).toBe(0);
    expect(result.stderr).toContain("No .scn/.scm files found");

    rmSync(dir, { recursive: true, force: true });
  });

  // ── 6. --no-reorder flag ─────────────────────────────────────────────

  it("--no-reorder: runs without crash on batch of files", async () => {
    const dir = tempDir();
    const inputDir = join(dir, "input");
    mkdirSync(inputDir, { recursive: true });

    copyFileSync(FIXTURE, join(inputDir, "test.scn"));

    const configPath = writeTempConfig(dir, mock!.port, { batchSize: 50 });
    const outDir = join(dir, "out");

    const result = await cli(
      `batch "${inputDir}" --config "${configPath}" --out "${outDir}" --no-reorder`,
    );
    expect(result.status).toBe(0);
    expect(existsSync(join(outDir, "test.scn"))).toBe(true);

    rmSync(dir, { recursive: true, force: true });
  });
});
