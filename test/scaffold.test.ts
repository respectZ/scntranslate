import { describe, it, expect } from "vitest";
import { execSync } from "node:child_process";

describe("scaffold", () => {
  it("--help prints program name and exits 0", () => {
    const result = execSync("node bin/scntranslate --help", {
      encoding: "utf-8",
      cwd: process.cwd(),
    });
    expect(result).toContain("scntranslate");
  });
});
