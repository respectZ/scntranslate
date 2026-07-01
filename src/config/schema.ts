import { z } from "zod";

// ── Sub-schemas (strict, used for final validation) ──

export const LlmSchema = z.object({
  baseURL: z.string().url().default("http://localhost:11434/v1"),
  model: z.string().min(1, "model is required"),
  apiKey: z.string().min(1).default("ollama"),
  concurrency: z.number().int().min(1).max(64).default(4),
  requestTimeoutMs: z.number().int().min(1000).default(120000),
  maxRetries: z.number().int().min(0).max(10).default(3),
  temperature: z.number().min(0).max(2).default(0.3),
});

export const TranslationSchema = z.object({
  source: z.string().min(1).default("ja"),
  target: z.string().min(1).default("en"),
  batchSize: z.number().int().min(1).max(50).default(15),
  skipIfNoCJK: z.boolean().default(true),
  retryPolicy: z.enum(["retry-skip-abort"]).default("retry-skip-abort"),
});

export const PathsSchema = z.object({
  outputDir: z.string().min(1).default("out"),
  cacheDir: z.string().min(1).default(".scntranslate"),
});

export const GlossarySchema = z.object({
  file: z.string().optional(),
});

export const PromptsSchema = z.object({
  systemFile: z.string().optional(),
});

// ── Top-level config schema (strict, used for final output) ──

export const ConfigSchema = z.object({
  llm: LlmSchema,
  translation: TranslationSchema.default({}),
  paths: PathsSchema.default({}),
  glossary: GlossarySchema.default({}),
  prompts: PromptsSchema.default({}),
});

// ── Partial input schema (accepts any subset, used for loading user YAML) ──

export const ConfigInputSchema = z.object({
  llm: LlmSchema.partial().optional().default({}),
  translation: TranslationSchema.partial().optional().default({}),
  paths: PathsSchema.partial().optional().default({}),
  glossary: GlossarySchema.optional().default({}),
  prompts: PromptsSchema.optional().default({}),
});

// ── Types ──

export type LlmConfig = z.infer<typeof LlmSchema>;
export type TranslationConfig = z.infer<typeof TranslationSchema>;
export type PathsConfig = z.infer<typeof PathsSchema>;
export type GlossaryConfig = z.infer<typeof GlossarySchema>;
export type PromptsConfig = z.infer<typeof PromptsSchema>;
export type Config = z.infer<typeof ConfigSchema>;
export type ConfigInput = z.infer<typeof ConfigInputSchema>;
