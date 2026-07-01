import { describe, it, expect, afterEach } from "vitest";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rmSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { TranslationCache } from "../src/cache/translation-cache.js";

/** Return a unique temp DB path and register cleanup so each test isolates. */
function tempDbPath(): string {
  const name = `test-cache-${randomBytes(6).toString("hex")}.db`;
  return join(tmpdir(), name);
}

describe("TranslationCache", () => {
  const cleanupPaths: string[] = [];

  afterEach(() => {
    for (const p of cleanupPaths.splice(0)) {
      try {
        rmSync(p, { force: true });
      } catch {
        // ignore cleanup errors
      }
    }
  });

  it("set → get round-trip returns the stored translation", () => {
    const dbPath = tempDbPath();
    cleanupPaths.push(dbPath);

    const cache = new TranslationCache(dbPath);
    cache.set("hello", "anon", "hola");
    const row = cache.get("hello", "anon");
    cache.close();

    expect(row).not.toBeNull();
    expect(row!.translation).toBe("hola");
    expect(row!.source_text).toBe("hello");
    expect(row!.speaker).toBe("anon");
    expect(row!.status).toBe("done");
  });

  it("get returns null for missing key", () => {
    const dbPath = tempDbPath();
    cleanupPaths.push(dbPath);

    const cache = new TranslationCache(dbPath);
    const row = cache.get("nonexistent", "anon");
    cache.close();

    expect(row).toBeNull();
  });

  it("bulkSet inserts all rows in a transaction", () => {
    const dbPath = tempDbPath();
    cleanupPaths.push(dbPath);

    const cache = new TranslationCache(dbPath);
    const entries = Array.from({ length: 10 }, (_, i) => ({
      text: `line-${i}`,
      speaker: "char",
      translation: `translated-${i}`,
    }));
    cache.bulkSet(entries);

    for (let i = 0; i < 10; i++) {
      const row = cache.get(`line-${i}`, "char");
      expect(row, `row ${i} should exist`).not.toBeNull();
      expect(row!.translation).toBe(`translated-${i}`);
    }
    cache.close();
  });

  it("countByStatus reflects correct counts", () => {
    const dbPath = tempDbPath();
    cleanupPaths.push(dbPath);

    const cache = new TranslationCache(dbPath);
    // Insert 2 done entries via set()
    cache.set("a", "spk", "ta");
    cache.set("b", "spk", "tb");

    // Manually insert an error entry via raw SQL to simulate status='error'
    const db = (cache as any).db;
    db.prepare(
      "INSERT OR REPLACE INTO translations (source_hash, source_text, speaker, translation, status, updated_at) VALUES (?, ?, ?, ?, 'error', datetime('now'))"
    ).run("hash-error", "fail", "spk", null);

    const counts = cache.countByStatus();
    cache.close();

    expect(counts.done).toBe(2);
    expect(counts.error).toBe(1);
    expect(counts.pending).toBe(0);
  });

  it("countByStatus returns zeroes when table is empty", () => {
    const dbPath = tempDbPath();
    cleanupPaths.push(dbPath);

    const cache = new TranslationCache(dbPath);
    const counts = cache.countByStatus();
    cache.close();

    expect(counts).toEqual({ pending: 0, done: 0, error: 0 });
  });

  it("persists data after close and reopen", () => {
    const dbPath = tempDbPath();
    cleanupPaths.push(dbPath);

    const cache1 = new TranslationCache(dbPath);
    cache1.set("persist", "char", "persisted-value");
    cache1.close();

    const cache2 = new TranslationCache(dbPath);
    const row = cache2.get("persist", "char");
    cache2.close();

    expect(row).not.toBeNull();
    expect(row!.translation).toBe("persisted-value");
  });

  it("enables WAL journal mode on construction", () => {
    const dbPath = tempDbPath();
    cleanupPaths.push(dbPath);

    const cache = new TranslationCache(dbPath);
    const db = (cache as any).db;
    const rows = db.pragma("journal_mode") as Array<{ journal_mode: string }>;
    cache.close();

    expect(rows[0]?.journal_mode).toBe("wal");
  });

  it("hashKey prevents speaker↔text collisions", () => {
    const dbPath = tempDbPath();
    cleanupPaths.push(dbPath);

    const cache = new TranslationCache(dbPath);
    const h1 = cache.hashKey("A", "BC");
    const h2 = cache.hashKey("AB", "C");
    cache.close();

    expect(h1).not.toBe(h2);
  });

  it("invalidate marks mismatched glossary entries as pending", () => {
    const dbPath = tempDbPath();
    cleanupPaths.push(dbPath);

    const cache = new TranslationCache(dbPath);
    cache.set("t1", "s", "v1", { glossaryHash: "g1" });
    cache.set("t2", "s", "v2", { glossaryHash: "g2" });
    cache.set("t3", "s", "v3", { glossaryHash: "g1" });

    // Changing glossary: invalidate all entries where glossary_hash != "g1"
    cache.invalidate("g1");

    // t1 (g1) should still be done
    const r1 = cache.get("t1", "s");
    expect(r1).not.toBeNull();
    expect(r1!.status).toBe("done");

    // t2 (g2) should now be pending → get() returns null (only done rows)
    const r2 = cache.get("t2", "s");
    expect(r2).toBeNull();

    // t3 (g1) should still be done
    const r3 = cache.get("t3", "s");
    expect(r3).not.toBeNull();

    cache.close();
  });

  it("speaker distinguishes same text from different speakers", () => {
    const dbPath = tempDbPath();
    cleanupPaths.push(dbPath);

    const cache = new TranslationCache(dbPath);
    cache.set("hello", "alice", "hola-alice");
    cache.set("hello", "bob", "hola-bob");

    const ra = cache.get("hello", "alice");
    const rb = cache.get("hello", "bob");

    cache.close();

    expect(ra).not.toBeNull();
    expect(rb).not.toBeNull();
    expect(ra!.translation).not.toBe(rb!.translation);
    expect(ra!.translation).toBe("hola-alice");
    expect(rb!.translation).toBe("hola-bob");
  });
});
