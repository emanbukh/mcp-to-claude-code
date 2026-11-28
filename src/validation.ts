import { existsSync, statSync, readFileSync, readdirSync } from "node:fs";
import { join, basename } from "node:path";

export interface ValidationResult {
  check: string;
  status: "PASSED" | "FAILED" | "SKIPPED" | "ERROR";
  detail?: string;
}

export interface TaskValidation {
  task_id: string;
  results: ValidationResult[];
  overall: "PASSED" | "FAILED" | "PARTIAL";
  timestamp: string;
}

export function validateArtifacts(artifactDir: string, requiredDeliverables?: string[]): ValidationResult[] {
  const results: ValidationResult[] = [];

  // Check directory exists
  if (!existsSync(artifactDir)) {
    results.push({ check: "artifact_directory_exists", status: "FAILED", detail: "Directory not found" });
    return results;
  }
  results.push({ check: "artifact_directory_exists", status: "PASSED" });

  // Walk directory for files
  const files = walkDir(artifactDir);
  results.push({ check: "files_found", status: files.length > 0 ? "PASSED" : "FAILED", detail: `${files.length} files` });

  // Check each file
  for (const file of files) {
    const stat = statSync(file);
    const filename = basename(file);
    const ext = filename.split(".").pop()?.toLowerCase() ?? "";

    // Non-empty check
    results.push({ check: `file_nonempty:${filename}`, status: stat.size > 0 ? "PASSED" : "FAILED", detail: `${stat.size} bytes` });

    // Syntax validation for known types
    if (ext === "json") {
      try {
        JSON.parse(readFileSync(file, "utf-8"));
        results.push({ check: `json_valid:${filename}`, status: "PASSED" });
      } catch (e) {
        results.push({ check: `json_valid:${filename}`, status: "FAILED", detail: String(e) });
      }
    }
    if (ext === "js" || ext === "mjs") {
      // Basic syntax check - try to parse with Function constructor
      try {
        const content = readFileSync(file, "utf-8");
        new Function(content);
        results.push({ check: `js_syntax:${filename}`, status: "PASSED" });
      } catch (e) {
        results.push({ check: `js_syntax:${filename}`, status: "FAILED", detail: String(e) });
      }
    }
    if (ext === "html") {
      const content = readFileSync(file, "utf-8");
      const hasDoctype = content.toLowerCase().includes("<!doctype") || content.toLowerCase().includes("<html");
      results.push({ check: `html_structure:${filename}`, status: hasDoctype ? "PASSED" : "FAILED" });
    }
  }

  // Check required deliverables
  if (requiredDeliverables) {
    for (const req of requiredDeliverables) {
      const found = files.some(f => basename(f).toLowerCase().includes(req.toLowerCase()) || f.includes(req));
      results.push({ check: `required:${req}`, status: found ? "PASSED" : "FAILED" });
    }
  }

  return results;
}

function walkDir(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) results.push(...walkDir(full));
    else if (entry.isFile()) results.push(full);
  }
  return results;
}
