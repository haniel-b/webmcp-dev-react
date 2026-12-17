import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { build as tsupBuild } from "tsup";

const __dirname = dirname(fileURLToPath(import.meta.url));
const packageRoot = resolve(__dirname, "../..");
const distEntry = resolve(packageRoot, "dist/index.mjs");
const fixtureHtmlPath = resolve(__dirname, "chrome-webmcp.fixture.html");
const chromeExecutable = process.env.CHROME_PATH || "/usr/bin/google-chrome";

function createFixtureEntrySource(sdkImportPath) {
  return `
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import {
  WebMCPProvider,
  useWebMCPContext,
  useWebMCPTool,
} from ${JSON.stringify(sdkImportPath)};

window.__e2eCounts = {
  searchExecutions: 0,
  deleteExecutions: 0,
};

function RegisteredTools() {
  const { isSupported, runtime, activeTools } = useWebMCPContext();

  const searchTool = useWebMCPTool({
    name: "search_docs",
    title: "Search Docs",
    description: "Search local documentation records",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", minLength: 1 },
        limit: { type: "integer", minimum: 1, maximum: 20 },
      },
      required: ["query"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      consequentialHint: false,
      untrustedContentHint: false,
      debugging: true,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: true,
    },
    execute: async ({ query, limit = 5 }) => {
      window.__e2eCounts.searchExecutions += 1;
      return { results: [query], limit };
    },
  });

  const deleteTool = useWebMCPTool({
    name: "delete_record",
    title: "Delete Record",
    description: "Delete a record by ID",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", minLength: 1 },
      },
      required: ["id"],
      additionalProperties: false,
    },
    requireConfirm: {
      title: "Confirm Record Deletion",
      description: "This will permanently delete the selected record.",
    },
    execute: async ({ id }) => {
      window.__e2eCounts.deleteExecutions += 1;
      return { deleted: id };
    },
  });

  return React.createElement(
    "div",
    null,
    React.createElement("div", { "data-testid": "is-supported" }, String(isSupported)),
    React.createElement("div", { "data-testid": "runtime" }, runtime),
    React.createElement("div", { "data-testid": "active-tools" }, activeTools.join(",")),
    React.createElement("div", { "data-testid": "search-registered" }, String(searchTool.isRegistered)),
    React.createElement("div", { "data-testid": "delete-registered" }, String(deleteTool.isRegistered))
  );
}

function App() {
  const [mounted, setMounted] = useState(true);

  return React.createElement(
    WebMCPProvider,
    null,
    React.createElement(
      "button",
      {
        type: "button",
        "data-testid": "toggle-mount",
        onClick: () => setMounted((v) => !v),
      },
      mounted ? "Unmount Tools" : "Mount Tools"
    ),
    mounted ? React.createElement(RegisteredTools) : React.createElement("div", { "data-testid": "unmounted" }, "unmounted")
  );
}

createRoot(document.getElementById("root")).render(React.createElement(App));
`;
}

function parseToolResult(raw) {
  if (typeof raw === "string") {
    return JSON.parse(raw);
  }
  return raw;
}

async function run() {
  assert.ok(
    existsSync(distEntry),
    `Built SDK not found at ${distEntry}. Run "pnpm --filter @webmcp-dev/react build" first.`
  );
  assert.ok(
    existsSync(chromeExecutable),
    `Chrome executable not found at ${chromeExecutable}`
  );

  const tmpDir = mkdtempSync(join(tmpdir(), "webmcp-e2e-"));
  let server = null;
  let browser = null;

  try {
    const entryFile = join(tmpDir, "entry.mjs");
    const outDir = join(tmpDir, "out");
    writeFileSync(entryFile, createFixtureEntrySource(distEntry), "utf8");

    await tsupBuild({
      entry: { app: entryFile },
      outDir,
      format: ["esm"],
      bundle: true,
      noExternal: [/.*/],
      platform: "browser",
      target: "es2022",
      splitting: false,
      sourcemap: false,
      dts: false,
      silent: true,
      define: {
        "process.env.NODE_ENV": '"production"',
      },
      esbuildOptions(options) {
        options.nodePaths = [resolve(packageRoot, "node_modules")];
      },
    });

    const bundledAppPath = join(outDir, "app.mjs");
    const bundledAppJs = existsSync(bundledAppPath)
      ? readFileSync(bundledAppPath, "utf8")
      : readFileSync(join(outDir, "app.js"), "utf8");
    const fixtureHtml = readFileSync(fixtureHtmlPath, "utf8");

    server = http.createServer((req, res) => {
      if (req.url === "/" || req.url === "/index.html") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(fixtureHtml);
        return;
      }
      if (req.url === "/app.js") {
        res.writeHead(200, { "content-type": "application/javascript; charset=utf-8" });
        res.end(bundledAppJs);
        return;
      }
      res.writeHead(404);
      res.end("Not found");
    });

    await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
    const address = server.address();
    assert.ok(address && typeof address === "object", "Failed to bind loopback server");
    const baseUrl = `http://127.0.0.1:${address.port}`;

    browser = await chromium.launch({
      executablePath: chromeExecutable,
      headless: true,
      args: [
        "--enable-features=WebMCP",
        "--enable-webmcp-testing",
        "--no-sandbox",
      ],
    });

    const page = await browser.newPage();
    const pageErrors = [];
    const externalRequests = [];

    page.on("pageerror", (err) => pageErrors.push(err.message));
    await page.route("**/*", (route) => {
      const url = route.request().url();
      if (url.startsWith(baseUrl)) {
        route.continue();
      } else {
        externalRequests.push(url);
        route.abort();
      }
    });

    await page.goto(baseUrl, { waitUntil: "networkidle" });

    // 1. Verify real document.modelContext registration & provider state
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="search-registered"]')?.textContent === "true" &&
        document.querySelector('[data-testid="delete-registered"]')?.textContent === "true",
      { timeout: 10_000 }
    );

    const providerState = await page.evaluate(() => ({
      isSupported: document.querySelector('[data-testid="is-supported"]')?.textContent,
      runtime: document.querySelector('[data-testid="runtime"]')?.textContent,
      activeTools: document.querySelector('[data-testid="active-tools"]')?.textContent,
    }));

    assert.equal(providerState.isSupported, "true");
    assert.equal(providerState.runtime, "document-model-context");
    assert.ok(providerState.activeTools?.includes("search_docs"));
    assert.ok(providerState.activeTools?.includes("delete_record"));

    // 2. Verify registered tools and strict 4-field ToolAnnotations in Chrome 159
    const chromeTools = await page.evaluate(async () => {
      const tools = await document.modelContext.getTools();
      return tools.map((t) => ({
        name: t.name,
        title: t.title,
        description: t.description,
        annotations: t.annotations ? { ...t.annotations } : null,
      }));
    });

    const searchMeta = chromeTools.find((t) => t.name === "search_docs");
    const deleteMeta = chromeTools.find((t) => t.name === "delete_record");
    assert.ok(searchMeta, "search_docs should be registered in Chrome document.modelContext");
    assert.ok(deleteMeta, "delete_record should be registered in Chrome document.modelContext");

    assert.deepEqual(searchMeta.annotations, {
      readOnlyHint: true,
      consequentialHint: false,
      untrustedContentHint: false,
      debugging: true,
    });
    assert.equal("destructiveHint" in (searchMeta.annotations ?? {}), false);
    assert.equal("idempotentHint" in (searchMeta.annotations ?? {}), false);
    assert.equal("openWorldHint" in (searchMeta.annotations ?? {}), false);
    assert.equal(deleteMeta.annotations?.consequentialHint, true);

    // 3. Verify pre-execution validation (valid JSON return + invalid structured error)
    const validRaw = await page.evaluate(async () => {
      const tools = await document.modelContext.getTools();
      const tool = tools.find((t) => t.name === "search_docs");
      return document.modelContext.executeTool(tool, { query: "webmcp", limit: 3 });
    });
    assert.deepEqual(parseToolResult(validRaw), { results: ["webmcp"], limit: 3 });

    const invalidRaw = await page.evaluate(async () => {
      const tools = await document.modelContext.getTools();
      const tool = tools.find((t) => t.name === "search_docs");
      return document.modelContext.executeTool(tool, { query: 123 });
    });
    const invalidParsed = parseToolResult(invalidRaw);
    assert.equal(invalidParsed.error, true);
    assert.equal(invalidParsed.code, "VALIDATION_ERROR");
    assert.ok(Array.isArray(invalidParsed.issues) && invalidParsed.issues.length > 0);

    const searchCountAfterValidation = await page.evaluate(
      () => window.__e2eCounts.searchExecutions
    );
    assert.equal(
      searchCountAfterValidation,
      1,
      "Invalid input must not invoke tool execute()"
    );

    // 4a. Verify native <dialog> HITL Confirm flow
    const approvePromise = page.evaluate(async () => {
      const tools = await document.modelContext.getTools();
      const tool = tools.find((t) => t.name === "delete_record");
      return document.modelContext.executeTool(tool, { id: "rec-1" });
    });

    await page.waitForSelector("dialog[open]", { timeout: 5_000 });
    const dialogTitle = await page.textContent("dialog[open]");
    assert.ok(dialogTitle?.includes("Confirm Record Deletion"));
    await page.click('dialog[open] button:has-text("Confirm")');

    const approvedRaw = await approvePromise;
    assert.deepEqual(parseToolResult(approvedRaw), { deleted: "rec-1" });
    assert.equal(await page.locator("dialog[open]").count(), 0);

    // 4b. Verify native <dialog> HITL Cancel flow
    const declinePromise = page.evaluate(async () => {
      const tools = await document.modelContext.getTools();
      const tool = tools.find((t) => t.name === "delete_record");
      return document.modelContext.executeTool(tool, { id: "rec-2" });
    });

    await page.waitForSelector("dialog[open]", { timeout: 5_000 });
    await page.click('dialog[open] button:has-text("Cancel")');

    const declinedRaw = await declinePromise;
    assert.deepEqual(parseToolResult(declinedRaw), {
      cancelled: true,
      reason: "user_declined",
    });

    const deleteCountAfterDecline = await page.evaluate(
      () => window.__e2eCounts.deleteExecutions
    );
    assert.equal(
      deleteCountAfterDecline,
      1,
      "Declined confirmation must not invoke tool execute()"
    );

    // 5. Verify AbortSignal unregistration on React component unmount
    await page.click('[data-testid="toggle-mount"]');
    await page.waitForSelector('[data-testid="unmounted"]', { timeout: 5_000 });

    const toolsAfterUnmount = await page.evaluate(async () => {
      const tools = await document.modelContext.getTools();
      return tools.map((t) => t.name);
    });
    assert.deepEqual(
      toolsAfterUnmount,
      [],
      "Unmounting React tool components must unregister all tools via AbortSignal"
    );

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join("; ")}`);
    assert.deepEqual(
      externalRequests,
      [],
      `Unexpected external network requests: ${externalRequests.join(", ")}`
    );

    console.log(
      "PASS: Chrome 159 WebMCP E2E verified (registerTool, 4-field ToolAnnotations, validation, native <dialog> confirm/cancel, AbortSignal unmount cleanup, zero external network requests)."
    );
  } finally {
    if (browser) {
      await browser.close();
    }
    if (server) {
      await new Promise((resolveClose) => server.close(resolveClose));
    }
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error("FAIL: Chrome 159 WebMCP E2E failed:", err);
  process.exitCode = 1;
});
