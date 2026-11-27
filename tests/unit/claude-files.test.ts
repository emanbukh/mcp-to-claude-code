import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { TestContext, createTestContext } from "../integration/helpers.js";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

type ToolContent = Array<{ type: string; text: string }>;

function parseResult(result: { content?: unknown }): unknown {
  return JSON.parse((result.content as ToolContent)[0].text);
}

function getTextContent(result: { content?: unknown }): string {
  return (result.content as ToolContent)[0].text;
}

describe("claude_files authorization (R2-001)", () => {
  let ctx: TestContext;
  let artDir: string;

  beforeEach(async () => {
    ctx = await createTestContext();
    artDir = path.join(ctx.runtimeDir, "artifacts");
  });

  afterEach(async () => {
    await ctx.cleanup();
  });

  it("rejects missing project_id with error", async () => {
    // project_id is required (zod min(1)), so omitting it should fail
    const result = await ctx.client.callTool({
      name: "claude_files",
      arguments: { mode: "list" },
    });
    expect(result.isError).toBe(true);
  });

  it("rejects missing task_id on read mode with error", async () => {
    const result = await ctx.client.callTool({
      name: "claude_files",
      arguments: { mode: "read", project_id: "proj-1", path: "test.txt" },
    });
    expect(result.isError).toBe(true);
    const parsed = parseResult(result) as { error: string };
    expect(parsed.error).toContain("task_id is required");
  });

  it("rejects unregistered artifact with error", async () => {
    const { task } = ctx.store.createTask({
      project_id: "proj-1",
      objective: "test",
      instructions: "test",
    });

    // Create the file on disk so path validation passes
    fs.writeFileSync(path.join(artDir, "nonexistent.txt"), "data");

    const result = await ctx.client.callTool({
      name: "claude_files",
      arguments: {
        mode: "read",
        project_id: "proj-1",
        task_id: task.task_id,
        path: "nonexistent.txt",
      },
    });
    expect(result.isError).toBe(true);
    const parsed = parseResult(result) as { error: string };
    expect(parsed.error).toContain("not a registered artifact");
  });

  it("rejects wrong project_id with error", async () => {
    const { task } = ctx.store.createTask({
      project_id: "proj-1",
      objective: "test",
      instructions: "test",
    });

    const result = await ctx.client.callTool({
      name: "claude_files",
      arguments: {
        mode: "read",
        project_id: "proj-wrong",
        task_id: task.task_id,
        path: "test.txt",
      },
    });
    expect(result.isError).toBe(true);
    const parsed = parseResult(result) as { error: string };
    expect(parsed.error).toContain("does not belong to project");
  });

  it("rejects wrong task_id with error", async () => {
    const { task: task1 } = ctx.store.createTask({
      project_id: "proj-1",
      objective: "test1",
      instructions: "test1",
    });
    const { task: task2 } = ctx.store.createTask({
      project_id: "proj-1",
      objective: "test2",
      instructions: "test2",
    });

    // Create a file and register it for task1
    const fileContent = "task1 artifact";
    fs.writeFileSync(path.join(artDir, "output.txt"), fileContent);
    const hash = crypto.createHash("sha256").update(Buffer.from(fileContent)).digest("hex");

    ctx.store.registerArtifact({
      task_id: task1.task_id,
      project_id: "proj-1",
      filename: "output.txt",
      path: "output.txt",
      sha256: hash,
      size_bytes: fileContent.length,
    });

    // Try to read with task2's ID
    const result = await ctx.client.callTool({
      name: "claude_files",
      arguments: {
        mode: "read",
        project_id: "proj-1",
        task_id: task2.task_id,
        path: "output.txt",
      },
    });
    expect(result.isError).toBe(true);
    const parsed = parseResult(result) as { error: string };
    expect(parsed.error).toContain("not registered for task");
  });

  it("rejects symlink escape via artifact path", async () => {
    const { task } = ctx.store.createTask({
      project_id: "proj-1",
      objective: "test",
      instructions: "test",
    });

    const result = await ctx.client.callTool({
      name: "claude_files",
      arguments: {
        mode: "read",
        project_id: "proj-1",
        task_id: task.task_id,
        path: "../../etc/passwd",
      },
    });
    expect(result.isError).toBe(true);
    const text = getTextContent(result);
    expect(text).toContain("error");
  });

  it("rejects artifact modified after registration (sha256 mismatch)", async () => {
    const { task } = ctx.store.createTask({
      project_id: "proj-1",
      objective: "test",
      instructions: "test",
    });

    const fileContent = "original content";
    const filePath = path.join(artDir, "test-file.txt");
    fs.writeFileSync(filePath, fileContent);
    const originalHash = crypto.createHash("sha256").update(Buffer.from(fileContent)).digest("hex");

    ctx.store.registerArtifact({
      task_id: task.task_id,
      project_id: "proj-1",
      filename: "test-file.txt",
      path: "test-file.txt",
      sha256: originalHash,
      size_bytes: fileContent.length,
    });

    // Modify the file on disk
    fs.writeFileSync(filePath, "tampered content");

    const result = await ctx.client.callTool({
      name: "claude_files",
      arguments: {
        mode: "read",
        project_id: "proj-1",
        task_id: task.task_id,
        path: "test-file.txt",
      },
    });
    expect(result.isError).toBe(true);
    const parsed = parseResult(result) as { error: string };
    expect(parsed.error).toContain("Integrity check failed");
  });

  it("valid authorized artifact retrieval returns content", async () => {
    const { task } = ctx.store.createTask({
      project_id: "proj-1",
      objective: "test",
      instructions: "test",
    });

    const fileContent = "hello world artifact";
    const filePath = path.join(artDir, "valid-artifact.txt");
    fs.writeFileSync(filePath, fileContent);
    const hash = crypto.createHash("sha256").update(Buffer.from(fileContent)).digest("hex");

    ctx.store.registerArtifact({
      task_id: task.task_id,
      project_id: "proj-1",
      filename: "valid-artifact.txt",
      path: "valid-artifact.txt",
      sha256: hash,
      size_bytes: fileContent.length,
    });

    const result = await ctx.client.callTool({
      name: "claude_files",
      arguments: {
        mode: "read",
        project_id: "proj-1",
        task_id: task.task_id,
        path: "valid-artifact.txt",
      },
    });
    expect(result.isError).toBeFalsy();
    const text = getTextContent(result);
    expect(text).toBe("hello world artifact");
  });
});
