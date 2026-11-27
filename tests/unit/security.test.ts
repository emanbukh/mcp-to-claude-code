import { describe, it, expect } from "vitest";
import { validatePath, redactSecrets } from "../../src/security.js";
import { resolve } from "node:path";

describe("validatePath", () => {
  const allowedDirs = ["/tmp/allowed", "/home/user/projects"];

  it("allows paths within allowed directory", () => {
    const result = validatePath("/tmp/allowed/subdir/file.txt", allowedDirs);
    expect(result).toBe(resolve("/tmp/allowed/subdir/file.txt"));
  });

  it("rejects path traversal (../../etc/passwd)", () => {
    expect(() =>
      validatePath("/tmp/allowed/../../etc/passwd", allowedDirs)
    ).toThrow();
  });

  it("rejects paths outside allowed directories", () => {
    expect(() =>
      validatePath("/etc/passwd", allowedDirs)
    ).toThrow();
  });

  it("rejects URL-encoded traversal (%2e%2e)", () => {
    expect(() =>
      validatePath("/tmp/allowed/%2e%2e/etc/passwd", allowedDirs)
    ).toThrow();
  });
});

describe("redactSecrets", () => {
  it("redacts API keys (sk-abc123... and ghp_xyz789...)", () => {
    const text = "Using key sk-abcdefghijklmnopqrstu and token ghp_xyzABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890";
    const result = redactSecrets(text);
    expect(result).not.toContain("sk-abcdefghijklmnopqrstu");
    expect(result).not.toContain("ghp_xyzABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890");
    expect(result).toContain("[REDACTED]");
  });

  it("redacts bearer tokens", () => {
    const text = "Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9";
    const result = redactSecrets(text);
    expect(result).not.toContain("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9");
    expect(result).toContain("[REDACTED]");
  });

  it("preserves non-secret text", () => {
    const text = "Hello, this is a normal message with no secrets.";
    const result = redactSecrets(text);
    expect(result).toBe(text);
  });
});
