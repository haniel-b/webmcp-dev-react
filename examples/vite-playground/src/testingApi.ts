import type {
  JsonSchemaObject,
  WebMCPModelContext,
  WebMCPToolAnnotations,
} from "@webmcp-dev/react";

/**
 * Shape returned by Chrome's `--enable-webmcp-testing` inspection API.
 */
export interface RegisteredChromeTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: JsonSchemaObject;
  annotations?: WebMCPToolAnnotations;
}

interface WebMCPTestingModelContext extends WebMCPModelContext {
  getTools?: () =>
    | Promise<ReadonlyArray<RegisteredChromeTool>>
    | ReadonlyArray<RegisteredChromeTool>;
  executeTool?: (
    tool: RegisteredChromeTool,
    input: unknown
  ) => Promise<unknown> | unknown;
}

function getTestingModelContext(): WebMCPTestingModelContext | null {
  if (typeof document === "undefined" || !document.modelContext) {
    return null;
  }
  return document.modelContext as WebMCPTestingModelContext;
}

/**
 * Returns true when Chrome is launched with both `--enable-features=WebMCP`
 * and `--enable-webmcp-testing`.
 */
export function hasWebMCPTestingApi(): boolean {
  const ctx = getTestingModelContext();
  return (
    ctx !== null &&
    typeof ctx.getTools === "function" &&
    typeof ctx.executeTool === "function"
  );
}

/**
 * Normalizes tool results because Chrome WebMCP testing APIs may return
 * serialized JSON strings or plain objects depending on the Chrome build.
 */
export function parseToolResult(raw: unknown): unknown {
  if (typeof raw !== "string") {
    return raw;
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

/**
 * Queries live tools registered in `document.modelContext` via Chrome's
 * testing API and clones plain fields for readable JSON rendering.
 */
export async function discoverChromeTools(): Promise<RegisteredChromeTool[]> {
  const ctx = getTestingModelContext();
  if (!ctx || typeof ctx.getTools !== "function") {
    throw new Error(
      "Chrome WebMCP testing API is unavailable. Launch Chrome 159+ with --enable-features=WebMCP --enable-webmcp-testing."
    );
  }

  const tools = await ctx.getTools();
  return tools.map((tool) => ({
    name: tool.name,
    ...(tool.title !== undefined ? { title: tool.title } : {}),
    ...(tool.description !== undefined ? { description: tool.description } : {}),
    ...(tool.annotations !== undefined
      ? { annotations: { ...tool.annotations } }
      : {}),
    ...(tool.inputSchema !== undefined ? { inputSchema: tool.inputSchema } : {}),
  }));
}

/**
 * Invokes a registered Chrome WebMCP tool by name through `executeTool`.
 */
export async function executeChromeTool(
  toolName: string,
  input: unknown
): Promise<unknown> {
  const ctx = getTestingModelContext();
  if (!ctx || typeof ctx.getTools !== "function" || typeof ctx.executeTool !== "function") {
    throw new Error(
      "Chrome WebMCP testing API is unavailable. Launch Chrome 159+ with --enable-features=WebMCP --enable-webmcp-testing."
    );
  }

  const tools = await ctx.getTools();
  const target = tools.find((tool) => tool.name === toolName);
  if (!target) {
    return {
      error: true,
      code: "TOOL_NOT_FOUND",
      message: `Tool "${toolName}" is not currently registered in document.modelContext.`,
    };
  }

  const raw = await ctx.executeTool(target, input);
  return parseToolResult(raw);
}
