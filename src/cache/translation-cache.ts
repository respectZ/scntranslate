import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import type { Statement } from "better-sqlite3";

export interface TranslationMeta {
  model?: string;
  sourceLang?: string;
  targetLang?: string;
  glossaryHash?: string;
}

export interface CacheRow {
  source_hash: string;
  source_text: string;
  speaker: string;
  translation: string | null;
  model: string | null;
  source_lang: string | null;
  target_lang: string | null;
  glossary_hash: string | null;
  status: string;
  created_at: string;
  updated_at: string;
}

export interface StatusCounts {
  pending: number;
  done: number;
  error: number;
}

const DDL = `
CREATE TABLE IF NOT EXISTS translations (
  source_hash TEXT PRIMARY KEY,
  source_text TEXT NOT NULL,
  speaker TEXT NOT NULL DEFAULT '',
  translation TEXT,
  model TEXT,
  source_lang TEXT,
  target_lang TEXT,
  glossary_hash TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_status ON translations(status);
`;

export class TranslationCache {
  private db: Database.Database;
  private stmtGet: Statement;
  private stmtSet: Statement;
  private stmtSetError: Statement;
  private stmtCountByStatus: Statement;
  private stmtInvalidate: Statement;

  constructor(dbPath: string) {
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("busy_timeout = 5000");
    this.db.exec(DDL);

    this.stmtGet = this.db.prepare(
      "SELECT source_hash, source_text, speaker, translation, model, source_lang, target_lang, glossary_hash, status, created_at, updated_at FROM translations WHERE source_hash = ? AND status = 'done'"
    );
    this.stmtSet = this.db.prepare(
      `INSERT OR REPLACE INTO translations
       (source_hash, source_text, speaker, translation, model, source_lang, target_lang, glossary_hash, status, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'done', datetime('now'))`
    );
    this.stmtSetError = this.db.prepare(
      `INSERT OR REPLACE INTO translations
       (source_hash, source_text, speaker, translation, model, source_lang, target_lang, glossary_hash, status, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'error', datetime('now'))`
    );
    this.stmtCountByStatus = this.db.prepare(
      "SELECT status, COUNT(*) AS count FROM translations GROUP BY status"
    );
    this.stmtInvalidate = this.db.prepare(
      "UPDATE translations SET status = 'pending', updated_at = datetime('now') WHERE glossary_hash != ? AND status = 'done'"
    );
  }

  /** Compute SHA-256 hash of speaker + NUL + text to prevent speaker↔text collisions. */
  hashKey(speaker: string, text: string): string {
    return createHash("sha256")
      .update(speaker + "\x00" + text)
      .digest("hex");
  }

  /** Retrieve a cached translation by text and speaker. Returns null if not found or not done. */
  get(text: string, speaker: string): CacheRow | null {
    const hash = this.hashKey(speaker, text);
    const row = this.stmtGet.get(hash) as CacheRow | undefined;
    return row ?? null;
  }

  /** Store a translation in the cache. Status is always 'done'. */
  set(
    text: string,
    speaker: string,
    translation: string,
    meta?: TranslationMeta
  ): void {
    const hash = this.hashKey(speaker, text);
    this.stmtSet.run(
      hash,
      text,
      speaker,
      translation,
      meta?.model ?? null,
      meta?.sourceLang ?? null,
      meta?.targetLang ?? null,
      meta?.glossaryHash ?? null
    );
  }

  /**
   * Store an error entry in the cache with status = 'error'.
   * The `translation` field is set to NULL to indicate no valid result.
   */
  setError(
    text: string,
    speaker: string,
    meta?: TranslationMeta
  ): void {
    const hash = this.hashKey(speaker, text);
    this.stmtSetError.run(
      hash,
      text,
      speaker,
      null,
      meta?.model ?? null,
      meta?.sourceLang ?? null,
      meta?.targetLang ?? null,
      meta?.glossaryHash ?? null
    );
  }

  /** Bulk-insert multiple rows inside a single transaction. */
  bulkSet(
    rows: Array<{
      text: string;
      speaker: string;
      translation: string;
      model?: string;
      sourceLang?: string;
      targetLang?: string;
      glossaryHash?: string;
    }>
  ): void {
    const insertMany = this.db.transaction(() => {
      for (const row of rows) {
        const hash = this.hashKey(row.speaker, row.text);
        this.stmtSet.run(
          hash,
          row.text,
          row.speaker,
          row.translation,
          row.model ?? null,
          row.sourceLang ?? null,
          row.targetLang ?? null,
          row.glossaryHash ?? null
        );
      }
    });
    insertMany();
  }

  /** Count rows grouped by status. Returns zeroes for missing statuses. */
  countByStatus(): StatusCounts {
    const rows = this.stmtCountByStatus.all() as Array<{
      status: string;
      count: number;
    }>;
    const map: Record<string, number> = {};
    for (const r of rows) {
      map[r.status] = r.count;
    }
    return {
      pending: map["pending"] ?? 0,
      done: map["done"] ?? 0,
      error: map["error"] ?? 0,
    };
  }

  /**
   * Invalidate all done entries whose glossary_hash differs from the given hash.
   * This marks them 'pending' so they will be re-translated with the updated glossary.
   */
  invalidate(glossaryHash: string): void {
    this.stmtInvalidate.run(glossaryHash);
  }

  /** Close the database connection. */
  close(): void {
    this.db.close();
  }
}
