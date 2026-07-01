export interface GlossaryEntry {
  en: string;
  note?: string;
}

export interface Glossary {
  characters: Record<string, GlossaryEntry>;
  terms: Record<string, GlossaryEntry>;
}
