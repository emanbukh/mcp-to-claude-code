import { describe, it, expect } from "vitest";
import path from "node:path";
import { SubprocessRunner } from "../../src/subprocess-runner.js";

const SCRIPTS_DIR = path.resolve("scripts");

describe("SubprocessRunner", () => {
  const runner = new SubprocessRunner();

  it("runs a simple command and captures output", async () => {
    const result = await runner.run("/bin/echo", ["hello world"], { timeout: 5000 });
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe("hello world");
    expect(result.timedOut).toBe(false);
    expect(result.cancelled).toBe(false);
  });

  it("captures stderr", async () => {
    const result = await runner.run("/bin/sh", ["-c", "echo error >&2; exit 1"], { timeout: 5000 });
    expect(result.exitCode).toBe(1);
    expect(result.stderr.trim()).toBe("error");
  });

  it("enforces timeout with SIGTERM then SIGKILL", async () => {
    // Use a process that traps SIGTERM so SIGKILL is needed to actually kill it
    const result = await runner.run("/bin/sh", ["-c", "trap '' TERM; sleep 60"], {
      timeout: 500,
      killGrace: 500,
    });
    expect(result.timedOut).toBe(true);
    expect(result.killed).toBe(true);
  }, 10000);

  it("supports abort signal cancellation", async () => {
    const controller = new AbortController();
    const runPromise = runner.run("/bin/sh", ["-c", "sleep 60"], {
      timeout: 30000,
      killGrace: 500,
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 200);
    const result = await runPromise;
    expect(result.cancelled).toBe(true);
  }, 10000);

  it("confirms process is dead after termination", async () => {
    const result = await runner.run("/bin/sh", ["-c", "sleep 60"], {
      timeout: 500,
      killGrace: 500,
    });
    expect(result.timedOut).toBe(true);
    const pid = result.pid;
    expect(pid).toBeDefined();
    // After SIGKILL the process should be gone — kill(pid, 0) should throw
    expect(() => process.kill(pid!, 0)).toThrow();
  }, 10000);

  it("runs mock-claude.sh and parses JSON output", async () => {
    const scriptPath = path.join(SCRIPTS_DIR, "mock-claude.sh");
    const result = await runner.run("/bin/bash", [scriptPath], { timeout: 5000 });
    expect(result.exitCode).toBe(0);
    const parsed = JSON.parse(result.stdout.trim());
    expect(parsed.type).toBe("result");
    expect(parsed.total_cost_usd).toBe(0.001);
  });

  it("handles spawn error for nonexistent command", async () => {
    const result = await runner.run("/nonexistent/binary/that/does/not/exist", [], { timeout: 5000 });
    expect(result.error).toBeDefined();
    expect(result.exitCode).toBeNull();
    expect(result.terminationConfirmed).toBe(true);
  });

  it("confirms process termination after kill", async () => {
    const result = await runner.run("/bin/sh", ["-c", "trap '' TERM; sleep 60"], {
      timeout: 500,
      killGrace: 500,
    });
    expect(result.timedOut).toBe(true);
    expect(result.terminationConfirmed).toBe(true);
  }, 10000);

  it("sets terminationConfirmed true for normal exit", async () => {
    const result = await runner.run("/bin/echo", ["hello"], { timeout: 5000 });
    expect(result.exitCode).toBe(0);
    expect(result.terminationConfirmed).toBe(true);
    expect(result.error).toBeUndefined();
  });

  it("runs mock-hermes.sh and parses stream events", async () => {
    const scriptPath = path.join(SCRIPTS_DIR, "mock-hermes.sh");
    const result = await runner.run("/bin/bash", [scriptPath], { timeout: 5000 });
    expect(result.exitCode).toBe(0);
    const lines = result.stdout
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    const events = lines.map((l) => JSON.parse(l));
    expect(events[0].type).toBe("start");
    expect(events[events.length - 1].type).toBe("end");
  });
});
