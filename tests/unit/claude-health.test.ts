import { describe, it, expect } from "vitest";
import {
  checkClaudeAvailable,
  checkHermesAvailable,
} from "../../src/claude-health.js";
import { execFileSync } from "node:child_process";

// Installed location differs per machine (~/.local/bin on the Mac mini, /opt/homebrew/bin on the MacBook)
const which = (bin: string): string | undefined => {
  try { return execFileSync("which", [bin], { encoding: "utf8" }).trim() || undefined; } catch { return undefined; }
};
const CLAUDE = which("claude");
const HERMES = which("hermes");

describe("checkClaudeAvailable", () => {
  it.skipIf(!CLAUDE)("detects an installed claude CLI", async () => {
    const result = await checkClaudeAvailable(CLAUDE!);
    expect(result.available).toBe(true);
    expect(result.version).toMatch(/\d+\.\d+/);
  }, 15000);

  it("reports unavailable for /nonexistent/claude", async () => {
    const result = await checkClaudeAvailable("/nonexistent/claude");
    expect(result.available).toBe(false);
    expect(result.error).toBeTruthy();
  });
});

describe("checkHermesAvailable", () => {
  it.skipIf(!HERMES)("detects an installed hermes CLI", async () => {
    const result = await checkHermesAvailable(HERMES!);
    expect(result.available).toBe(true);
    expect(result.model).toBeTruthy();
  }, 20000);

  it("reports unavailable for /nonexistent/hermes", async () => {
    const result = await checkHermesAvailable("/nonexistent/hermes");
    expect(result.available).toBe(false);
    expect(result.error).toBeTruthy();
  });
});
