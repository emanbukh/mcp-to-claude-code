import { describe, it, expect } from "vitest";
// @ts-expect-error — plain .mjs script without type declarations
import { delegationPrompt } from "../../scripts/delegation-prompt.mjs";

describe("delegationPrompt", () => {
  const text: string = delegationPrompt("https://gw.example", "dtkn_abc");

  it("points delegate, status and cancel at the gateway URL", () => {
    expect(text).toContain("curl -s -X POST https://gw.example/internal/delegate");
    expect(text).toContain("https://gw.example/internal/task/CHILD_TASK_ID");
    expect(text).toContain("https://gw.example/internal/task/CHILD_TASK_ID/cancel");
  });

  it("uses the task-scoped delegation token on every call", () => {
    expect(text.match(/X-Delegation-Token: dtkn_abc/g)).toHaveLength(3);
  });

  it("never mentions the node token header", () => {
    expect(text).not.toMatch(/X-Node-Token/i);
  });
});
