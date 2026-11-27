import { resolve, normalize } from "node:path";

/**
 * Validates that a path is safe and within one of the allowed directories.
 * Rejects URL-encoded traversals and paths outside allowed directories.
 */
export function validatePath(inputPath: string, allowedDirs: string[]): string {
  // Reject URL-encoded traversals (case-insensitive)
  if (/%2e|%2f/i.test(inputPath)) {
    throw new Error(
      `Path contains URL-encoded traversal sequences: ${inputPath}`
    );
  }

  // Resolve and normalize the path
  const resolved = resolve(normalize(inputPath));

  // Verify the resolved path is under one of the allowed directories
  const isAllowed = allowedDirs.some((dir) => {
    const normalizedDir = resolve(normalize(dir));
    // Ensure the path starts with the allowed dir followed by a separator or is the dir itself
    return (
      resolved === normalizedDir ||
      resolved.startsWith(normalizedDir + "/")
    );
  });

  if (!isAllowed) {
    throw new Error(
      `Path "${resolved}" is not within any allowed directory: ${allowedDirs.join(", ")}`
    );
  }

  return resolved;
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
