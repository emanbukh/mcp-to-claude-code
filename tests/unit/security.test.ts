import { describe, it, expect } from "vitest";
import { validatePath, redactSecrets } from "../../src/security.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

describe("validatePath", () => {
  // Use a real temp dir to avoid macOS /tmp -> /private/tmp symlink issues
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "sectest-"));
  const allowedDir = path.join(tmpBase, "allowed");
  fs.mkdirSync(allowedDir, { recursive: true });
  fs.mkdirSync(path.join(allowedDir, "subdir"), { recursive: true });
  const allowedDirs = [allowedDir];

  it("allows paths within allowed directory", () => {
    const result = validatePath(path.join(allowedDir, "subdir", "file.txt"), allowedDirs);
    expect(result).toBe(fs.realpathSync(allowedDir) + "/subdir/file.txt");
  });

  it("rejects path traversal (../../etc/passwd)", () => {
    expect(() =>
      validatePath(path.join(allowedDir, "../../etc/passwd"), allowedDirs)
    ).toThrow();
  });

  it("rejects paths outside allowed directories", () => {
    expect(() =>
      validatePath("/etc/passwd", allowedDirs)
    ).toThrow();
  });

  it("rejects URL-encoded traversal (%2e%2e)", () => {
    expect(() =>
      validatePath(path.join(allowedDir, "%2e%2e/etc/passwd"), allowedDirs)
    ).toThrow();
  });

  it("rejects symlink pointing outside allowed directory", () => {
    const symlinkPath = path.join(allowedDir, "escape-link");
    // Create a symlink pointing to /tmp (outside allowed dir)
    try { fs.unlinkSync(symlinkPath); } catch { /* ignore */ }
    fs.symlinkSync("/usr", symlinkPath);
    try {
      expect(() =>
        validatePath(path.join(symlinkPath, "bin"), allowedDirs)
      ).toThrow();
    } finally {
      fs.unlinkSync(symlinkPath);
    }
  });

  it("rejects path under a symlinked parent that escapes", () => {
    const parentLink = path.join(allowedDir, "parent-link");
    try { fs.unlinkSync(parentLink); } catch { /* ignore */ }
    fs.symlinkSync("/var", parentLink);
    try {
      expect(() =>
        validatePath(path.join(parentLink, "log/syslog"), allowedDirs)
      ).toThrow();
    } finally {
      fs.unlinkSync(parentLink);
    }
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
