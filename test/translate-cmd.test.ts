import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse, Server } from "node:http";
import {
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
  receivedIds: Set<number>;
}

/** Start a mock LLM HTTP server that returns `T{id}` for each line. */
function startMockServer(): Promise<MockServer> {
  const state = {
    server: null as unknown as Server,
    port: 0,
    callCount: 0,
    receivedIds: new Set<number>(),
  };

  return new Promise((resolve, reject) => {
    const s = createServer((req: IncomingMessage, res: ServerResponse) => {
      let body = "";
      req.on("data", (chunk: Buffer) => {
        body += chunk.toString();
      });
      req.on("end", () => {
        state.callCount++;
        let ids: number[] = [];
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
              ids = lines.map((l) => l.id);
              for (const id of ids) state.receivedIds.add(id);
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
function writeTempConfig(dir: string, mockPort: number): string {
  const outDir = join(dir, "out");
  const cacheDir = join(dir, "cache");
  const config = [
    "llm:",
    `  baseURL: http://127.0.0.1:${mockPort}/v1`,
    "  model: test-model",
    "  apiKey: test-key",
    "  concurrency: 1",
    "translation:",
    "  source: ja",
    "  target: en",
    "  batchSize: 50",
    "  skipIfNoCJK: false",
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
function cli(args: string): Promise<{ stdout: string; stderr: string; status: number | null }> {
  return new Promise((resolve, reject) => {
    const parts: string[] = [];
    let current = "";
    let inQuote = false;
    for (const ch of args) {
      if (ch === '"') {
        inQuote = !inQuote;
      } else if (ch === " " && !inQuote) {
        if (current) { parts.push(current); current = ""; }
      } else {
        current += ch;
      }
    }
    if (current) parts.push(current);

    const child = spawn("node", ["bin/scntranslate", ...parts], {
      cwd: process.cwd(),
      stdio: "pipe",
      timeout: 30000,
    });

    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (d: Buffer) => { stdout += d.toString(); });
    child.stderr.on("data", (d: Buffer) => { stderr += d.toString(); });
    child.on("error", (err: Error) => reject(err));
    child.on("close", (code: number | null) => {
      resolve({ stdout, stderr, status: code });
    });
  });
}

// ---- Test Suite --------------------------------------------------------

describe("translate command", () => {
  let mock: MockServer | null = null;
  let testDir: string;

  beforeAll(async () => {
    mock = await startMockServer();
    testDir = tempDir();
  }, 10000);

  afterAll(() => {
    if (mock) mock.server.close();
    if (testDir && existsSync(testDir)) {
      rmSync(testDir, { recursive: true, force: true });
    }
  });

  afterEach(() => {
    if (mock) {
      mock.callCount = 0;
      mock.receivedIds.clear();
    }
  });

  // ── 1. Full pipeline ─────────────────────────────────────────────────

  it("full pipeline: produces valid output file with 186 translated strings", async () => {
    const configPath = writeTempConfig(testDir, mock!.port);
    const outPath = join(testDir, "out", "extra_01.txt.scn");

    const result = await cli(`translate "${FIXTURE}" --config "${configPath}"`);
    expect(result.status).toBe(0);

    expect(existsSync(outPath)).toBe(true);

    // Extract translated output to verify
    const extractResult = await cli(`extract "${outPath}"`);
    const match = extractResult.stdout.match(/\[[\s\S]*\]/);
    expect(match).toBeTruthy();
    const records = JSON.parse(match![0]) as Array<{
      id: number;
      text: string;
    }>;
    expect(records.length).toBe(186);

    // All strings should have T{id} prefix from mock
    for (const rec of records) {
      expect(rec.text).toBeTruthy();
      expect(rec.text).toMatch(/^T\d+/);
    }

    // Stderr summary
    expect(result.stderr).toContain("Wrote");
    expect(result.stderr).toContain("186 strings");

    // Mock should have been called at least once
    expect(mock!.callCount).toBeGreaterThan(0);
  });

  // ── 2. Cache replay ─────────────────────────────────────────────────

  it("re-run hits cache: second run makes zero new API calls", async () => {
    const dir = tempDir();
    const configPath = writeTempConfig(dir, mock!.port);
    mock!.callCount = 0;

    // First run — populate cache
    const r1 = await cli(`translate "${FIXTURE}" --config "${configPath}"`);
    expect(r1.status).toBe(0);
    const firstCallCount = mock!.callCount;
    expect(firstCallCount).toBeGreaterThan(0);

    // Second run — everything should be cached
    mock!.callCount = 0;
    const r2 = await cli(`translate "${FIXTURE}" --config "${configPath}"`);
    expect(r2.status).toBe(0);
    expect(mock!.callCount).toBe(0);

    // Cleanup
    rmSync(dir, { recursive: true, force: true });
  });

  // ── 3. --no-reorder ─────────────────────────────────────────────────

  it("--no-reorder: runs without crash and produces correct count", async () => {
    const configPath = writeTempConfig(testDir, mock!.port);
    const outPath = join(testDir, "out", "extra_01_no_reorder.txt.scn");

    const result = await cli(
      `translate "${FIXTURE}" --no-reorder --config "${configPath}" --out "${outPath}"`,
    );
    expect(result.status).toBe(0);
    expect(existsSync(outPath)).toBe(true);

    const extractResult = await cli(`extract "${outPath}"`);
    const match = extractResult.stdout.match(/\[[\s\S]*\]/);
    expect(match).toBeTruthy();
    const records = JSON.parse(match![0]) as Array<{
      id: number;
      text: string;
    }>;
    expect(records.length).toBe(186);
  });

  // ── 4. skipIfNoCJK ──────────────────────────────────────────────────

  it("skipIfNoCJK: only CJK strings sent to mock LLM", async () => {
    const dir = tempDir();

    // Extract all strings from the fixture
    const extractResult = await cli(`extract "${FIXTURE}"`);
    const match = extractResult.stdout.match(/\[[\s\S]*\]/);
    const allRecords = JSON.parse(match![0]) as Array<{
      id: number;
      text: string;
    }>;

    // Replace strings at indices 5-8 with ASCII-only text
    const modifiedRecords = allRecords.map(
      (rec: { id: number; text: string }, idx: number) => {
        if (idx === 5) return { id: rec.id, text: "Hello world" };
        if (idx === 6) return { id: rec.id, text: "Good morning" };
        if (idx === 7) return { id: rec.id, text: "Plain ASCII text here" };
        if (idx === 8) return { id: rec.id, text: "Another English line" };
        return rec;
      },
    );

    // Pack modified strings into a new .scn
    const jsonPath = join(dir, "mixed.json");
    writeFileSync(jsonPath, JSON.stringify(modifiedRecords, null, 2), "utf-8");
    const scnPath = join(dir, "mixed.scn");
    const packResult = await cli(
      `pack "${FIXTURE}" --strings "${jsonPath}" --out "${scnPath}"`,
    );
    expect(packResult.status).toBe(0);

    // Write config with skipIfNoCJK enabled
    const outDir2 = join(dir, "out");
    const cacheDir2 = join(dir, "cache");
    const skipConfig = [
      "llm:",
      `  baseURL: http://127.0.0.1:${mock!.port}/v1`,
      "  model: test-model",
      "  apiKey: test-key",
      "  concurrency: 1",
      "translation:",
      "  source: ja",
      "  target: en",
      "  batchSize: 2",
      "  skipIfNoCJK: true",
      "paths:",
      `  outputDir: ${outDir2.replace(/\\/g, "/")}`,
      `  cacheDir: ${cacheDir2.replace(/\\/g, "/")}`,
    ].join("\n");
    const configPath = join(dir, "config.yaml");
    writeFileSync(configPath, skipConfig, "utf-8");

    const outPath = join(dir, "out", "mixed.scn");
    mock!.callCount = 0;
    mock!.receivedIds.clear();

    // Run translate with skipIfNoCJK
    const transResult = await cli(
      `translate "${scnPath}" --config "${configPath}" --out "${outPath}"`,
    );
    expect(transResult.status).toBe(0);

    // Extract translated output
    const translatedOut = await cli(`extract "${outPath}"`);
    const transMatch = translatedOut.stdout.match(/\[[\s\S]*\]/);
    const transRecords = JSON.parse(transMatch![0]) as Array<{
      id: number;
      text: string;
    }>;
    expect(transRecords.length).toBe(allRecords.length);

    // ASCII strings (indices 5-8 in logical order) should pass through unchanged
    for (let i = 5; i <= 8; i++) {
      const original = modifiedRecords[i]!.text;
      const translated = transRecords.find(
        (r) => r.id === modifiedRecords[i]!.id,
      );
      expect(translated).toBeDefined();
      expect(translated!.text).toBe(original);
    }

    // Strings at logical positions 5-8 are ASCII — should NOT be sent to mock
    expect(mock!.receivedIds.has(5)).toBe(false);
    expect(mock!.receivedIds.has(6)).toBe(false);
    expect(mock!.receivedIds.has(7)).toBe(false);
    expect(mock!.receivedIds.has(8)).toBe(false);
    // Some CJK strings at other positions should have been sent
    expect(mock!.receivedIds.size).toBeGreaterThan(0);

    // Cleanup
    rmSync(dir, { recursive: true, force: true });
  });

  // ── 5. --out flag ───────────────────────────────────────────────────

  it("--out flag writes to custom path, not to default out/", async () => {
    const dir = tempDir();
    const configPath = writeTempConfig(dir, mock!.port);
    const customOut = join(dir, "custom_output.scn");

    const result = await cli(
      `translate "${FIXTURE}" --config "${configPath}" --out "${customOut}"`,
    );
    expect(result.status).toBe(0);

    expect(existsSync(customOut)).toBe(true);
    expect(existsSync(join(dir, "out", "extra_01.txt.scn"))).toBe(false);

    rmSync(dir, { recursive: true, force: true });
  });

  // ── 6. Missing file error ───────────────────────────────────────────

  it("reports error for missing input file", async () => {
    const configPath = writeTempConfig(testDir, mock!.port);
    const result = await cli(
      `translate "nonexistent.scn" --config "${configPath}"`,
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/ENOENT|no such file|not found/i);
  });
});
