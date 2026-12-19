import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";

const __dirname = dirname(fileURLToPath(import.meta.url));
const distDir = resolve(__dirname, "..", "dist");
const esmPath = resolve(distDir, "index.mjs");
const cjsPath = resolve(distDir, "index.cjs");

const MAX_GZIPPED_ESM_BYTES = 12_288; // 12 KiB

describe("@webmcp-dev/react bundle guardrails", () => {
  const esmText = readFileSync(esmPath, "utf8");
  const cjsText = readFileSync(cjsPath, "utf8");

  it('preserves "use client"; on line 1 of both ESM and CJS bundles', () => {
    expect(esmText.split(/\r?\n/)[0]?.trim()).toBe('"use client";');
    expect(cjsText.split(/\r?\n/)[0]?.trim()).toBe('"use client";');
  });

  it("stays under the 12 KiB (12,288 B) gzipped minified ESM bundle budget", () => {
    const rawBytes = readFileSync(esmPath);
    const gzippedBytes = gzipSync(rawBytes, { level: 6 });

    expect(gzippedBytes.byteLength).toBeGreaterThan(0);
    expect(gzippedBytes.byteLength).toBeLessThan(MAX_GZIPPED_ESM_BYTES);
  });

  it("contains zero forbidden network or telemetry APIs in ESM and CJS outputs", () => {
    const forbiddenNetworkPatterns: Array<[string, RegExp]> = [
      ["fetch", /\bfetch\b/],
      ["XMLHttpRequest", /\bXMLHttpRequest\b/],
      ["sendBeacon", /\bsendBeacon\b/],
      ["WebSocket", /\bWebSocket\b/],
      ["EventSource", /\bEventSource\b/],
    ];

    for (const [label, pattern] of forbiddenNetworkPatterns) {
      expect(esmText, `ESM bundle must not reference ${label}`).not.toMatch(
        pattern
      );
      expect(cjsText, `CJS bundle must not reference ${label}`).not.toMatch(
        pattern
      );
    }
  });

  it("contains zero removed or non-existent WebMCP APIs in ESM and CJS outputs", () => {
    const forbiddenWebMCPPatterns: Array<[string, RegExp]> = [
      ["unregisterTool", /\bunregisterTool\b/],
      ["provideContext", /\bprovideContext\b/],
      ["clearContext", /\bclearContext\b/],
      ["requestUserInteraction", /\brequestUserInteraction\b/],
    ];

    for (const [label, pattern] of forbiddenWebMCPPatterns) {
      expect(esmText, `ESM bundle must not reference ${label}`).not.toMatch(
        pattern
      );
      expect(cjsText, `CJS bundle must not reference ${label}`).not.toMatch(
        pattern
      );
    }
  });

  it("contains zero CSP-violating or XSS-sink constructs in ESM and CJS outputs", () => {
    const forbiddenCspPatterns: Array<[string, RegExp]> = [
      ["eval", /\beval\s*\(/],
      ["new Function", /\bnew\s+Function\b/],
      ["innerHTML", /\binnerHTML\b/],
      ["dangerouslySetInnerHTML", /\bdangerouslySetInnerHTML\b/],
    ];

    for (const [label, pattern] of forbiddenCspPatterns) {
      expect(esmText, `ESM bundle must not use ${label}`).not.toMatch(pattern);
      expect(cjsText, `CJS bundle must not use ${label}`).not.toMatch(pattern);
    }
  });

  it("contains zero setInterval late-injection polling in ESM and CJS outputs", () => {
    expect(esmText, "ESM bundle must not use setInterval").not.toMatch(
      /\bsetInterval\b/
    );
    expect(cjsText, "CJS bundle must not use setInterval").not.toMatch(
      /\bsetInterval\b/
    );
  });
});
