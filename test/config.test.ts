import { describe, it, expect, beforeAll } from "vitest";
import { writeFileSync, unlinkSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { tmpdir } from "node:os";
import "dotenv/config";

// Tests will fail RED until the loader module is created.
// We import AFTER dotenv so process.env has values.
// Use dynamic import to avoid build errors before the module exists.
const loadModule = () => import("../src/config/loader.js");

function tempYamlPath(name: string): string {
  const dir = resolve(tmpdir(), "scntranslate-config-test");
  mkdirSync(dir, { recursive: true });
  return resolve(dir, name);
}

function cleanup(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    /* ignore */
  }
}

describe("config loader", () => {
  describe("valid YAML with defaults", () => {
    it("fills defaults when only llm.model is set", async () => {
      const path = tempYamlPath("minimal.yaml");
      writeFileSync(path, "llm:\n  model: qwen2.5\n");

      try {
        const { loadConfig } = await loadModule();
        const config = loadConfig(path);

        expect(config.llm.model).toBe("qwen2.5");
        expect(config.llm.concurrency).toBe(4);
        expect(config.llm.requestTimeoutMs).toBe(120000);
        expect(config.llm.maxRetries).toBe(3);
        expect(config.llm.temperature).toBe(0.3);
        expect(config.translation.source).toBe("ja");
        expect(config.translation.target).toBe("en");
        expect(config.translation.batchSize).toBe(15);
        expect(config.translation.skipIfNoCJK).toBe(true);
        expect(config.translation.retryPolicy).toBe("retry-skip-abort");
        expect(config.paths.outputDir).toBe("out");
        expect(config.paths.cacheDir).toBe(".scntranslate");
      } finally {
        cleanup(path);
      }
    });
  });

  describe("missing required field", () => {
    it("throws mentioning 'model' when llm.model is missing", async () => {
      const path = tempYamlPath("no-model.yaml");
      writeFileSync(path, "llm:\n  baseURL: http://localhost:11434/v1\n");

      try {
        const { loadConfig } = await loadModule();
        expect(() => loadConfig(path)).toThrow(/model/i);
      } finally {
        cleanup(path);
      }
    });
  });

  describe("env interpolation", () => {
    it("resolves ${LLM_API_KEY} from process.env", async () => {
      process.env.TEST_API_KEY = "sk-test-12345";
      const path = tempYamlPath("env-interp.yaml");
      writeFileSync(path, "llm:\n  model: qwen2.5\n  apiKey: ${TEST_API_KEY}\n");

      try {
        const { loadConfig } = await loadModule();
        const config = loadConfig(path);
        expect(config.llm.apiKey).toBe("sk-test-12345");
      } finally {
        cleanup(path);
        delete process.env.TEST_API_KEY;
      }
    });

    it("throws when env var is not set", async () => {
      const path = tempYamlPath("missing-env.yaml");
      writeFileSync(path, "llm:\n  model: qwen2.5\n  apiKey: ${MISSING_ENV_VAR_XYZ}\n");

      try {
        const { loadConfig } = await loadModule();
        expect(() => loadConfig(path)).toThrow(/MISSING_ENV_VAR_XYZ/);
      } finally {
        cleanup(path);
      }
    });
  });

  describe("invalid field value", () => {
    it("throws mentioning url/baseURL for invalid URL", async () => {
      const path = tempYamlPath("bad-url.yaml");
      writeFileSync(path, "llm:\n  model: qwen2.5\n  baseURL: not-a-url\n");

      try {
        const { loadConfig } = await loadModule();
        expect(() => loadConfig(path)).toThrow(/url|baseURL/i);
      } finally {
        cleanup(path);
      }
    });
  });

  describe("out-of-range values", () => {
    it("rejects concurrency > 64", async () => {
      const path = tempYamlPath("hi-concurrency.yaml");
      writeFileSync(path, "llm:\n  model: qwen2.5\n  concurrency: 128\n");

      try {
        const { loadConfig } = await loadModule();
        expect(() => loadConfig(path)).toThrow();
      } finally {
        cleanup(path);
      }
    });

    it("rejects batchSize > 50", async () => {
      const path = tempYamlPath("hi-batch.yaml");
      writeFileSync(path, "llm:\n  model: qwen2.5\ntranslation:\n  batchSize: 100\n");

      try {
        const { loadConfig } = await loadModule();
        expect(() => loadConfig(path)).toThrow();
      } finally {
        cleanup(path);
      }
    });
  });
});
