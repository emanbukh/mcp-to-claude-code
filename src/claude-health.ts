import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync } from "node:fs";

const execFileAsync = promisify(execFile);

export interface ExecutableCheck {
  available: boolean;
  version?: string;
  model?: string;
  error?: string;
}

export async function checkClaudeAvailable(
  claudePath: string
): Promise<ExecutableCheck> {
  if (!existsSync(claudePath)) {
    return { available: false, error: "Executable not found" };
  }

  try {
    const { stdout } = await execFileAsync(claudePath, ["--version"], {
      timeout: 10000,
    });
    const version = stdout.trim().replace(/ \(Claude Code\)$/, "");
    return { available: true, version };
  } catch (err) {
    return { available: false, error: String(err) };
  }
}

export async function checkHermesAvailable(
  hermesPath: string
): Promise<ExecutableCheck> {
  if (!existsSync(hermesPath)) {
    return { available: false, error: "Executable not found" };
  }

  try {
    const { stdout } = await execFileAsync(hermesPath, ["status"], {
      timeout: 15000,
    });
    const match = stdout.match(/Model:\s*(\S+)/);
    const model = match ? match[1] : undefined;
    return { available: true, model };
  } catch (err) {
    return { available: false, error: String(err) };
  }
}
