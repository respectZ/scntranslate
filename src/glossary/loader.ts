import { readFileSync } from "node:fs";
import { parse } from "yaml";
import type { Glossary, GlossaryEntry } from "./types.js";

function isValidEntry(value: unknown): value is GlossaryEntry {
  if (typeof value !== "object" || value === null) return false;
  const obj = value as Record<string, unknown>;
  return typeof obj.en === "string";
}

function cleanRecord(
  raw: unknown,
  label: string,
): Record<string, GlossaryEntry> {
  if (typeof raw !== "object" || raw === null) return {};
  const result: Record<string, GlossaryEntry> = {};
  for (const [key, value] of Object.entries(
    raw as Record<string, unknown>,
  )) {
    if (isValidEntry(value)) {
      const entry: GlossaryEntry = { en: value.en };
      if (value.note !== undefined) {
        if (typeof value.note === "string") {
          entry.note = value.note;
        } else {
          console.warn(
            `glossary: "${key}" in ${label} has non-string note — omitting note`,
          );
        }
      }
      result[key] = entry;
    } else {
      console.warn(
        `glossary: skipping malformed entry "${key}" in ${label} (missing "en")`,
      );
    }
  }
  return result;
}

/**
 * Load a YAML glossary file.
 * Returns null if the path is undefined or the file is missing (non-fatal).
 * Malformed individual entries are skipped with a warning.
 */
export function loadGlossary(path?: string | null): Glossary | null {
  if (path == null) return null;
  try {
    const content = readFileSync(path, "utf-8");
    const raw = parse(content);
    if (typeof raw !== "object" || raw === null) {
      console.warn(`glossary: ${path} is not a YAML mapping — treating as empty`);
      return { characters: {}, terms: {} };
    }
    const obj = raw as Record<string, unknown>;
    return {
      characters: cleanRecord(obj.characters, "characters"),
      terms: cleanRecord(obj.terms, "terms"),
    };
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return null;
    console.warn(`glossary: failed to load ${path}:`, String(err));
    return null;
  }
}
