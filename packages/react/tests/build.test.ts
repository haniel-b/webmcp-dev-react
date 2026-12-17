import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { z as z4 } from "zod";
import { z as z3 } from "zod-v3";
import type {
  JsonSchemaObject,
  ToolSchemaInput,
  UseWebMCPToolOptions,
  WebMCPModelContext,
  WebMCPToolManager,
} from "../src/index.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const packageRoot = resolve(__dirname, "..");
const distDir = resolve(packageRoot, "dist");

describe("@webmcp-dev/react build artifacts", () => {
  it("emits ESM, CJS, and declaration files", () => {
    expect(existsSync(resolve(distDir, "index.mjs"))).toBe(true);
    expect(existsSync(resolve(distDir, "index.cjs"))).toBe(true);
    expect(existsSync(resolve(distDir, "index.d.ts"))).toBe(true);
    expect(existsSync(resolve(distDir, "index.d.cts"))).toBe(true);
  });

  it('preserves "use client"; on line 1 of both ESM and CJS bundles', () => {
    const esmFirstLine = readFileSync(resolve(distDir, "index.mjs"), "utf8")
      .split(/\r?\n/)[0]
      ?.trim();
    const cjsFirstLine = readFileSync(resolve(distDir, "index.cjs"), "utf8")
      .split(/\r?\n/)[0]
      ?.trim();

    expect(esmFirstLine).toBe('"use client";');
    expect(cjsFirstLine).toBe('"use client";');
  });

  it("declares zero runtime dependencies in package.json", () => {
    const pkg = JSON.parse(
      readFileSync(resolve(packageRoot, "package.json"), "utf8")
    ) as {
      name: string;
      dependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
      peerDependenciesMeta?: Record<string, { optional?: boolean }>;
      sideEffects?: boolean;
    };

    expect(pkg.name).toBe("@webmcp-dev/react");
    expect(pkg.sideEffects).toBe(false);
    expect(Object.keys(pkg.dependencies ?? {})).toHaveLength(0);
    expect(pkg.peerDependencies?.react).toBe("^18.2.0 || ^19.0.0");
    expect(pkg.peerDependencies?.zod).toBe("^3.24.0 || ^4.0.0");
    expect(pkg.peerDependenciesMeta?.zod?.optional).toBe(true);
  });

  it("accepts Zod v4, Zod v3, and raw JSON Schema in ToolSchemaInput and ambient browser globals", () => {
    const zodV4Schema: ToolSchemaInput<{ query: string }> = z4.object({
      query: z4.string(),
    });
    const zodV3Schema: ToolSchemaInput<{ count: number }> = z3.object({
      count: z3.number(),
    });
    const jsonSchema: JsonSchemaObject = {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    };

    const options: UseWebMCPToolOptions<{ query: string }, { ok: boolean }> = {
      name: "search_items",
      description: "Search items",
      inputSchema: zodV4Schema,
      annotations: { readOnlyHint: true },
      execute: async ({ query }) => ({ ok: query.length > 0 }),
    };

    const docContext: WebMCPModelContext | undefined = document.modelContext;
    const winManager: WebMCPToolManager | undefined = window.toolManager;
    const navContext: WebMCPModelContext | undefined = navigator.modelContext;

    expect(zodV4Schema).toBeDefined();
    expect(zodV3Schema).toBeDefined();
    expect(jsonSchema.type).toBe("object");
    expect(options.name).toBe("search_items");
    expect(docContext).toBeUndefined();
    expect(winManager).toBeUndefined();
    expect(navContext).toBeUndefined();
  });
});
