import { describe, it, expect } from "vitest";

import { isAllowedOrigin, isAllowedHost } from "../../src/security.js";

describe("HTTP transport hardening (F-007)", () => {
  describe("origin validation", () => {
    it("allows requests with no origin header", () => {
      expect(isAllowedOrigin(undefined)).toBe(true);
    });

    it("allows localhost origins", () => {
      expect(isAllowedOrigin("http://localhost:3000")).toBe(true);
      expect(isAllowedOrigin("http://localhost")).toBe(true);
      expect(isAllowedOrigin("https://localhost:8080")).toBe(true);
    });

    it("allows 127.0.0.1 origins", () => {
      expect(isAllowedOrigin("http://127.0.0.1:3000")).toBe(true);
      expect(isAllowedOrigin("http://127.0.0.1")).toBe(true);
    });

    it("allows ::1 (IPv6 localhost)", () => {
      expect(isAllowedOrigin("http://[::1]:3000")).toBe(true);
    });

    it("rejects external origins", () => {
      expect(isAllowedOrigin("https://evil.com")).toBe(false);
      expect(isAllowedOrigin("http://192.168.1.1:3000")).toBe(false);
      expect(isAllowedOrigin("https://example.com")).toBe(false);
    });

    it("rejects malformed origins", () => {
      expect(isAllowedOrigin("not-a-url")).toBe(false);
    });
  });

  describe("host validation (R2-004)", () => {
    it("accepts localhost", () => {
      expect(isAllowedHost("localhost")).toBe(true);
    });

    it("accepts 127.0.0.1:3000", () => {
      expect(isAllowedHost("127.0.0.1:3000")).toBe(true);
    });

    it("accepts localhost:3000", () => {
      expect(isAllowedHost("localhost:3000")).toBe(true);
    });

    it("rejects undefined host", () => {
      expect(isAllowedHost(undefined)).toBe(false);
    });

    it("rejects external hostnames", () => {
      expect(isAllowedHost("evil.com")).toBe(false);
      expect(isAllowedHost("192.168.1.1:3000")).toBe(false);
      expect(isAllowedHost("example.com:8080")).toBe(false);
    });
  });
});
