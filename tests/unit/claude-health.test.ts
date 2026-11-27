import { describe, it, expect } from "vitest";
import {
  checkClaudeAvailable,
  checkHermesAvailable,
} from "../../src/claude-health.js";

describe("checkClaudeAvailable", () => {
  it("detects claude at /Users/eb/.local/bin/claude", async () => {
    const result = await checkClaudeAvailable("/Users/eb/.local/bin/claude");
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
  it("detects hermes at /Users/eb/.local/bin/hermes", async () => {
    const result = await checkHermesAvailable("/Users/eb/.local/bin/hermes");
    expect(result.available).toBe(true);
    expect(result.model).toBeTruthy();
  }, 20000);

  it("reports unavailable for /nonexistent/hermes", async () => {
    const result = await checkHermesAvailable("/nonexistent/hermes");
    expect(result.available).toBe(false);
    expect(result.error).toBeTruthy();
  });
});
