import type { Command } from "commander";
import { register as registerExtract } from "./extract.js";
import { register as registerValidate } from "./validate.js";
import { register as registerPack } from "./pack.js";
import { register as registerTranslate } from "./translate.js";
import { register as registerBatch } from "./batch.js";

const modules = [
  { register: registerExtract },
  { register: registerValidate },
  { register: registerPack },
  { register: registerTranslate },
  { register: registerBatch },
];

export function registerAll(program: Command): void {
  for (const mod of modules) {
    mod.register(program);
  }
}
