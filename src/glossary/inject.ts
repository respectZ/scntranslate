import type { Glossary, GlossaryEntry } from "./types.js";

function filterBySubstring(
  entries: Record<string, GlossaryEntry>,
  batchTexts: string[],
): Record<string, GlossaryEntry> {
  const result: Record<string, GlossaryEntry> = {};
  for (const [key, entry] of Object.entries(entries)) {
    if (batchTexts.some((text) => text.includes(key))) {
      result[key] = entry;
    }
  }
  return result;
}

/**
 * Select only glossary entries whose source key appears as a substring
 * in at least one of the batch texts. Returns a new Glossary.
 * If glossary is null/undefined, returns an empty glossary.
 */
export function selectRelevantEntries(
  glossary: Glossary | null | undefined,
  batchTexts: string[],
): Glossary {
  if (!glossary) {
    return { characters: {}, terms: {} };
  }
  return {
    characters: filterBySubstring(glossary.characters, batchTexts),
    terms: filterBySubstring(glossary.terms, batchTexts),
  };
}
