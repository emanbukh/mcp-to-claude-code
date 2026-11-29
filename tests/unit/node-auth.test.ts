import { describe, it, expect, beforeAll, afterAll } from "vitest";
import express from "express";
import type { Server } from "node:http";
import { requireNodeToken } from "../../src/auth.js";

function startApp(expected: string | null): Promise<{ server: Server; url: string }> {
  const app = express();
  app.use("/internal/node", requireNodeToken(expected));
  app.get("/internal/node/poll", (_req, res) => { res.json({ ok: true }); });
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({ server, url: `http://127.0.0.1:${port}/internal/node/poll` });
    });
  });
}

describe("requireNodeToken", () => {
  describe("with a configured token", () => {
    let server: Server;
    let url: string;
    beforeAll(async () => ({ server, url } = await startApp("node-secret")));
    afterAll(() => new Promise<void>((r) => server.close(() => r())));

    it("rejects a request with no token", async () => {
      const res = await fetch(url);
      expect(res.status).toBe(401);
    });

    it("rejects a wrong token", async () => {
      const res = await fetch(url, { headers: { "X-Node-Token": "wrong" } });
      expect(res.status).toBe(403);
    });

    it("rejects a token of a different length", async () => {
      const res = await fetch(url, { headers: { "X-Node-Token": "node-secret-longer" } });
      expect(res.status).toBe(403);
    });

    it("allows the correct token", async () => {
      const res = await fetch(url, { headers: { "X-Node-Token": "node-secret" } });
      expect(res.status).toBe(200);
    });
  });

  describe("without a configured token (local dev)", () => {
    let server: Server;
    let url: string;
    beforeAll(async () => ({ server, url } = await startApp(null)));
    afterAll(() => new Promise<void>((r) => server.close(() => r())));

    it("allows requests", async () => {
      const res = await fetch(url);
      expect(res.status).toBe(200);
    });
  });
});
