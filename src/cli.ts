import { Command } from "commander";
import { registerAll } from "./commands/index.js";

export const cli = new Command();

cli
  .name("scntranslate")
  .version("0.1.0")
  .description(
    "Batch-translate KirikiriZ visual novel .scn files (Japanese → English) via a local OpenAI-compatible LLM."
  );

// Command-module auto-discovery: each module under src/commands/
// exports a register(program: Command): void function.
registerAll(cli);
