import { selectRelevantEntries } from "../glossary/inject.js";
import type { Glossary, GlossaryEntry } from "../glossary/types.js";
import { loadSystemPrompt } from "./system.js";

/**
 * Format a glossary section (characters or terms) into lines.
 * Each line: "source → target" or "source → target  # note"
 * Returns a placeholder string if the record is empty.
 */
function formatGlossarySection(
  entries: Record<string, GlossaryEntry>,
  emptyLabel: string,
): string {
  const keys = Object.keys(entries);
  if (keys.length === 0) return emptyLabel;

  return keys
    .map((key) => {
      const entry = entries[key]!;
      const line = `${key} → ${entry.en}`;
      return entry.note ? `${line}  # ${entry.note}` : line;
    })
    .join("\n");
}

export interface BuildBatchPromptResult {
  system: string;
  user: string;
}

/**
 * Build a system + user prompt pair for a batch of strings.
 * Injects only glossary entries relevant to the batch texts.
 */
export function buildBatchPrompt(
  strings: { id: number; text: string }[],
  glossary: Glossary | null | undefined,
  sourceLang: string = "Japanese",
  targetLang: string = "English",
  systemPromptPath?: string,
): BuildBatchPromptResult {
  const relevant = selectRelevantEntries(
    glossary,
    strings.map((s) => s.text),
  );

  const charSection = formatGlossarySection(
    relevant.characters,
    "No character names in this batch.",
  );
  const termSection = formatGlossarySection(
    relevant.terms,
    "No specialized terms in this batch.",
  );

  // Load the system prompt template and fill placeholders
  let system = loadSystemPrompt(systemPromptPath);
  system = system.replace(/\{source_language\}/g, sourceLang);
  system = system.replace(/\{target_language\}/g, targetLang);
  system = system.replace(/\{character_glossary\}/g, charSection);
  system = system.replace(/\{terminology_glossary\}/g, termSection);

  // Build the user prompt with embedded JSON
  const linesJson = JSON.stringify({ lines: strings }, null, 2);
  const user = [
    `Translate these ${sourceLang} visual novel lines to ${targetLang}. Respond with a JSON object:`,
    "{",
    '  "translations": [',
    '    {"id": <number>, "text": "<translated>"}',
    "  ]",
    "}",
    "Preserve ALL line breaks, whitespace, and placeholders (\\uE000N\\uE001) exactly.",
    "",
    "Lines to translate:",
    linesJson,
  ].join("\n");

  return { system, user };
}
