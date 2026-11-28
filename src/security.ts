import { resolve, normalize, dirname } from "node:path";
import fs from "node:fs";

/**
 * Resolves the canonical (symlink-resolved) path for a given input.
 * For existing paths, uses realpathSync directly.
 * For nonexistent paths, walks up to the nearest existing ancestor,
 * resolves that, then appends the remaining segments.
 */
function canonicalize(inputPath: string): string {
  const resolved = resolve(normalize(inputPath));
  try {
    return fs.realpathSync(resolved);
  } catch {
    // Path doesn't exist — walk up to nearest existing ancestor
    const parent = dirname(resolved);
    if (parent === resolved) {
      // Reached filesystem root
      return resolved;
    }
    const canonParent = canonicalize(parent);
    const tail = resolved.slice(parent.length);
    return canonParent + tail;
  }
}

/**
 * Validates that a path is safe and within one of the allowed directories.
 * Resolves symlinks to prevent escape via symbolic links.
 * Rejects URL-encoded traversals and paths outside allowed directories.
 */
export function validatePath(inputPath: string, allowedDirs: string[]): string {
  // Reject URL-encoded traversals (case-insensitive)
  if (/%2e|%2f/i.test(inputPath)) {
    throw new Error(
      `Path contains URL-encoded traversal sequences: ${inputPath}`
    );
  }

  // Canonicalize the path (resolves symlinks)
  const canonical = canonicalize(inputPath);

  // Verify the canonical path is under one of the allowed directories
  const isAllowed = allowedDirs.some((dir) => {
    const normalizedDir = canonicalize(dir);
    return (
      canonical === normalizedDir ||
      canonical.startsWith(normalizedDir + "/")
    );
  });

  if (!isAllowed) {
    throw new Error(
      `Path "${canonical}" is not within any allowed directory: ${allowedDirs.join(", ")}`
    );
  }

  return canonical;
}

/**
 * Checks if an HTTP Origin header value is from localhost.
 * Returns true for no origin (same-origin/non-browser), localhost, 127.0.0.1, ::1.
 */
export function isAllowedOrigin(origin: string | undefined): boolean {
  if (!origin) return true;
  try {
    const url = new URL(origin);
    return (
      url.hostname === "localhost" ||
      url.hostname === "127.0.0.1" ||
      url.hostname === "::1" ||
      url.hostname === "[::1]" ||
      extraAllowedHosts.has(url.hostname)
    );
  } catch {
    return false;
  }
}

/**
 * Checks if an HTTP Host header value is from localhost.
 * Returns true for localhost, 127.0.0.1, ::1 (with optional port).
 * Returns false for undefined or external hostnames.
 * ALLOWED_HOSTS env var adds additional permitted hostnames (comma-separated).
 */
const extraAllowedHosts = new Set(
  (process.env.ALLOWED_HOSTS ?? "").split(",").map(h => h.trim()).filter(Boolean)
);

export function isAllowedHost(host: string | undefined): boolean {
  if (!host) return false;
  // Strip port if present
  const hostname = host.replace(/:\d+$/, "");
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1" ||
    hostname === "[::1]" ||
    extraAllowedHosts.has(hostname)
  );
}

/**
 * Redacts secrets from text, replacing them with "[REDACTED]".
 */
export function redactSecrets(text: string): string {
  const patterns: RegExp[] = [
    // OpenAI API keys: sk- followed by 20+ alphanumeric chars
    /sk-[a-zA-Z0-9]{20,}/g,
    // GitHub Personal Access Tokens: ghp_ followed by 36+ alphanumeric chars
    /ghp_[a-zA-Z0-9]{36,}/g,
    // Bearer tokens
    /Bearer\s+\S+/g,
    // Key/token/secret/password/api_key assignments followed by non-whitespace
    /(?:token|key|secret|password|api_key)=\S+/gi,
    // JWT-like tokens: eyJ[base64].[base64] (at least two dot-separated base64 parts)
    /eyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)?/g,
    // ANTHROPIC_API_KEY=value
    /ANTHROPIC_API_KEY=\S+/g,
  ];

  let result = text;
  for (const pattern of patterns) {
    result = result.replace(pattern, "[REDACTED]");
  }

  return result;
}
