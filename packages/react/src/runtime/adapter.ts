import type {
  JsonSchemaObject,
  ToolExecuteContext,
  WebMCPBrowserExecuteContext,
  WebMCPBrowserToolDescriptor,
  WebMCPRuntimeKind,
  WebMCPToolAnnotations,
  WebMCPToolManagerNaturalLanguageProperties,
  WebMCPToolManagerToolDescriptor,
} from "../types.js";

export interface NormalizedToolDescriptor {
  name: string;
  title?: string;
  description: string;
  inputSchema: JsonSchemaObject;
  outputSchema?: JsonSchemaObject;
  annotations?: WebMCPToolAnnotations;
  execute: (
    input: unknown,
    context: ToolExecuteContext
  ) => unknown | Promise<unknown>;
}

export interface RuntimeAdapter {
  readonly kind: Exclude<WebMCPRuntimeKind, "unsupported">;
  registerTool: (
    descriptor: NormalizedToolDescriptor,
    signal: AbortSignal
  ) => Promise<void>;
  waitForToolsUntil: (promise: Promise<void>) => void;
}

export interface DetectRuntimeAdapterOptions {
  allowLegacyNavigatorFallback?: boolean;
}

export interface CombinedAbortSignal {
  readonly signal: AbortSignal;
  readonly cleanup: () => void;
}

const noop = (): void => {};

function isAdapterProductionEnv(): boolean {
  const proc = (globalThis as { process?: { env?: { NODE_ENV?: string } } })
    .process;
  return proc?.env?.NODE_ENV === "production";
}

function warnWaitForToolsUntilError(err: unknown): void {
  if (!isAdapterProductionEnv()) {
    console.warn("[@webmcp-dev/react] waitForToolsUntil failed:", err);
  }
}

function invokeWaitForToolsUntil(
  target: {
    waitForToolsUntil?: (promise: Promise<unknown>) => Promise<unknown> | void;
  },
  promise: Promise<void>
): void {
  if (typeof target.waitForToolsUntil !== "function") {
    return;
  }

  try {
    const result = target.waitForToolsUntil(promise);
    if (
      result !== null &&
      result !== undefined &&
      typeof (result as PromiseLike<unknown>).then === "function"
    ) {
      Promise.resolve(result).catch(warnWaitForToolsUntilError);
    }
  } catch (err) {
    warnWaitForToolsUntilError(err);
  }
}

export function combineAbortSignals(
  ...signals: ReadonlyArray<AbortSignal | undefined>
): CombinedAbortSignal {
  const activeSignals = signals.filter(
    (sig): sig is AbortSignal => sig !== undefined
  );

  if (activeSignals.length === 0) {
    return { signal: new AbortController().signal, cleanup: noop };
  }

  if (activeSignals.length === 1) {
    return { signal: activeSignals[0]!, cleanup: noop };
  }

  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.any === "function") {
    return {
      signal: AbortSignal.any(activeSignals),
      cleanup: noop,
    };
  }

  const controller = new AbortController();

  for (const sig of activeSignals) {
    if (sig.aborted) {
      controller.abort(sig.reason);
      return { signal: controller.signal, cleanup: noop };
    }
  }

  const listeners: Array<{ signal: AbortSignal; handler: () => void }> = [];

  const cleanup = (): void => {
    for (const entry of listeners) {
      entry.signal.removeEventListener("abort", entry.handler);
    }
    listeners.length = 0;
  };

  for (const sig of activeSignals) {
    const handler = (): void => {
      cleanup();
      controller.abort(sig.reason);
    };
    listeners.push({ signal: sig, handler });
    sig.addEventListener("abort", handler, { once: true });
  }

  return { signal: controller.signal, cleanup };
}

function wrapExecute(
  execute: NormalizedToolDescriptor["execute"],
  registrationSignal: AbortSignal
): WebMCPBrowserToolDescriptor["execute"] {
  return (rawInput: unknown, rawContext?: WebMCPBrowserExecuteContext) => {
    const normalizedInput =
      rawInput === undefined || rawInput === null ? {} : rawInput;
    const signal = rawContext?.signal ?? registrationSignal;
    return execute(normalizedInput, { signal });
  };
}

function buildModelContextPayload(
  descriptor: NormalizedToolDescriptor,
  registrationSignal: AbortSignal
): WebMCPBrowserToolDescriptor {
  const payload: WebMCPBrowserToolDescriptor = {
    name: descriptor.name,
    description: descriptor.description,
    inputSchema: descriptor.inputSchema,
    execute: wrapExecute(descriptor.execute, registrationSignal),
  };

  if (descriptor.title !== undefined) {
    payload.title = descriptor.title;
  }
  if (descriptor.outputSchema !== undefined) {
    payload.outputSchema = descriptor.outputSchema;
  }
  if (descriptor.annotations !== undefined) {
    payload.annotations = descriptor.annotations;
  }

  return payload;
}

function buildToolManagerPayload(
  descriptor: NormalizedToolDescriptor,
  registrationSignal: AbortSignal
): WebMCPToolManagerToolDescriptor {
  const naturalLanguageProperties: WebMCPToolManagerNaturalLanguageProperties = {
    description: descriptor.description,
    inputSchema: descriptor.inputSchema,
  };

  if (descriptor.title !== undefined) {
    naturalLanguageProperties.title = descriptor.title;
  }
  if (descriptor.outputSchema !== undefined) {
    naturalLanguageProperties.outputSchema = descriptor.outputSchema;
  }
  if (descriptor.annotations !== undefined) {
    naturalLanguageProperties.annotations = descriptor.annotations;
  }

  return {
    name: descriptor.name,
    naturalLanguageProperties,
    execute: wrapExecute(descriptor.execute, registrationSignal),
  };
}

export function detectRuntimeAdapter(
  options: DetectRuntimeAdapterOptions = {}
): RuntimeAdapter | null {
  if (
    typeof document !== "undefined" &&
    typeof document.modelContext?.registerTool === "function"
  ) {
    const target = document.modelContext;
    return {
      kind: "document-model-context",
      async registerTool(descriptor, signal) {
        await target.registerTool(
          buildModelContextPayload(descriptor, signal),
          { signal }
        );
      },
      waitForToolsUntil(promise) {
        invokeWaitForToolsUntil(target, promise);
      },
    };
  }

  if (
    typeof window !== "undefined" &&
    typeof window.toolManager?.registerTool === "function"
  ) {
    const target = window.toolManager;
    return {
      kind: "window-tool-manager",
      async registerTool(descriptor, signal) {
        await target.registerTool(
          buildToolManagerPayload(descriptor, signal),
          { signal }
        );
      },
      waitForToolsUntil(promise) {
        invokeWaitForToolsUntil(target, promise);
      },
    };
  }

  if (
    options.allowLegacyNavigatorFallback === true &&
    typeof navigator !== "undefined" &&
    typeof navigator.modelContext?.registerTool === "function"
  ) {
    const target = navigator.modelContext;
    return {
      kind: "legacy-navigator",
      async registerTool(descriptor, signal) {
        await target.registerTool(
          buildModelContextPayload(descriptor, signal),
          { signal }
        );
      },
      waitForToolsUntil(promise) {
        invokeWaitForToolsUntil(target, promise);
      },
    };
  }

  return null;
}
