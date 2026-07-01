import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import "dotenv/config";
import { parse as parseYaml } from "yaml";
import { ConfigSchema, type Config } from "./schema.js";

/**
 * Recursively interpolate `${ENV_VAR}` placeholders in string values.
 * Works on strings, arrays, and objects. Throws if an env var is not set.
 */
function interpolateEnv(value: unknown): unknown {
  if (typeof value === "string") {
    return value.replace(/\$\{([^}]+)\}/g, (_match, varName: string) => {
      const envVal = process.env[varName];
      if (envVal === undefined) {
        throw new Error(
          `Environment variable "${varName}" is not set (referenced in config)`
        );
      }
      return envVal;
    });
  }

  if (Array.isArray(value)) {
    return value.map(interpolateEnv);
  }

  if (value !== null && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      result[key] = interpolateEnv(val);
    }
    return result;
  }

  return value;
}

/**
 * Format zod validation errors into a human-readable message.
 */
function formatZodErrors(error: import("zod").ZodError): string {
  const issues = error.issues.map((issue) => {
    const path = issue.path.length > 0 ? issue.path.join(".") : "(root)";
    return `  - ${path}: ${issue.message}`;
  });
  return `Config validation failed:\n${issues.join("\n")}`;
}

/**
 * Load and validate config from a YAML file.
 *
 * @param configPath - Path to the YAML config file. Defaults to "config.yaml" in CWD.
 * @returns A validated Config object with defaults applied.
 * @throws If the file is missing, YAML is malformed, env vars are missing, or values fail validation.
 */
export function loadConfig(configPath?: string): Config {
  const filePath = resolve(configPath ?? "config.yaml");

  let raw: unknown;
  try {
    const content = readFileSync(filePath, "utf-8");
    raw = parseYaml(content);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(`Config file not found: ${filePath}`);
    }
    throw new Error(
      `Failed to read or parse config file "${filePath}": ${(err as Error).message}`
    );
  }

  // Interpolate env vars before validation
  let interpolated: unknown;
  try {
    interpolated = interpolateEnv(raw);
  } catch (err) {
    throw err; // re-throw env interpolation errors as-is
  }

  const result = ConfigSchema.safeParse(interpolated);

  if (!result.success) {
    throw new Error(formatZodErrors(result.error));
  }

  return result.data;
}
