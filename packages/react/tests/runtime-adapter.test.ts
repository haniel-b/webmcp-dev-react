import { afterEach, describe, expect, it, vi } from "vitest";
import {
  combineAbortSignals,
  detectRuntimeAdapter,
  type NormalizedToolDescriptor,
} from "../src/runtime/adapter.js";
import { sanitizeToolAnnotations } from "../src/runtime/annotations.js";
import type {
  WebMCPBrowserToolDescriptor,
  WebMCPModelContext,
  WebMCPToolAnnotations,
  WebMCPToolManager,
  WebMCPToolManagerToolDescriptor,
} from "../src/types.js";

function createSampleDescriptor(
  overrides: Partial<NormalizedToolDescriptor> = {}
): NormalizedToolDescriptor {
  return {
    name: "export_invoices",
    title: "Export Invoices",
    description: "Export invoices as CSV",
    inputSchema: {
      type: "object",
      properties: { format: { type: "string" } },
    },
    outputSchema: {
      type: "object",
      properties: { exportedCount: { type: "number" } },
    },
    annotations: { readOnlyHint: false, consequentialHint: true },
    execute: vi.fn(async (input, context) => ({
      input,
      aborted: context.signal.aborted,
    })),
    ...overrides,
  };
}

function clearBrowserWebMCPGlobals(): void {
  if (typeof document !== "undefined") {
    delete document.modelContext;
  }
  if (typeof window !== "undefined") {
    delete window.toolManager;
  }
  if (typeof navigator !== "undefined") {
    delete (navigator as { modelContext?: WebMCPModelContext }).modelContext;
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  clearBrowserWebMCPGlobals();
});

describe("sanitizeToolAnnotations", () => {
  it("forwards all four standard boolean W3C WebIDL ToolAnnotations unaltered", () => {
    const input: WebMCPToolAnnotations = {
      readOnlyHint: true,
      consequentialHint: false,
      untrustedContentHint: true,
      debugging: false,
    };

    expect(sanitizeToolAnnotations(input)).toEqual({
      readOnlyHint: true,
      consequentialHint: false,
      untrustedContentHint: true,
      debugging: false,
    });
  });

  it("silently strips non-standard keys and non-boolean values", () => {
    const input = {
      readOnlyHint: true,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
      customExtra: "nope",
      debugging: "true",
      untrustedContentHint: 1,
      consequentialHint: null,
    } as unknown as WebMCPToolAnnotations;

    expect(sanitizeToolAnnotations(input)).toEqual({
      readOnlyHint: true,
    });
  });

  it("omits annotations entirely when no valid fields remain", () => {
    expect(sanitizeToolAnnotations(undefined)).toBeUndefined();
    expect(sanitizeToolAnnotations({})).toBeUndefined();
    expect(
      sanitizeToolAnnotations({
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      } as unknown as WebMCPToolAnnotations)
    ).toBeUndefined();
  });

  it("defaults consequentialHint to true when requireConfirm is truthy and consequentialHint is omitted", () => {
    expect(sanitizeToolAnnotations(undefined, true)).toEqual({
      consequentialHint: true,
    });
    expect(
      sanitizeToolAnnotations({ readOnlyHint: false }, { title: "Confirm?" })
    ).toEqual({
      readOnlyHint: false,
      consequentialHint: true,
    });
    expect(
      sanitizeToolAnnotations(undefined, () => true)
    ).toEqual({
      consequentialHint: true,
    });
  });

  it("respects explicit consequentialHint: false even when requireConfirm is truthy", () => {
    expect(
      sanitizeToolAnnotations({ consequentialHint: false }, true)
    ).toEqual({
      consequentialHint: false,
    });
  });

  it("does not add consequentialHint when requireConfirm is false or omitted", () => {
    expect(sanitizeToolAnnotations({ readOnlyHint: true }, false)).toEqual({
      readOnlyHint: true,
    });
    expect(sanitizeToolAnnotations(undefined, false)).toBeUndefined();
  });
});

describe("detectRuntimeAdapter", () => {
  it("returns null on unsupported browsers (Safari/Firefox)", () => {
    clearBrowserWebMCPGlobals();
    expect(detectRuntimeAdapter()).toBeNull();
    expect(detectRuntimeAdapter({ allowLegacyNavigatorFallback: true })).toBeNull();
  });

  it("returns null safely during SSR when document, window, and navigator are undefined", () => {
    vi.stubGlobal("document", undefined);
    vi.stubGlobal("window", undefined);
    vi.stubGlobal("navigator", undefined);

    expect(detectRuntimeAdapter()).toBeNull();
    expect(detectRuntimeAdapter({ allowLegacyNavigatorFallback: true })).toBeNull();
  });

  it("detects document.modelContext with highest priority and forwards descriptor + signal", async () => {
    const docRegister = vi.fn(async () => undefined);
    const winRegister = vi.fn(async () => undefined);
    const navRegister = vi.fn<WebMCPModelContext["registerTool"]>(
      async () => undefined
    );

    document.modelContext = { registerTool: docRegister };
    window.toolManager = { registerTool: winRegister };
    Object.defineProperty(navigator, "modelContext", {
      value: { registerTool: navRegister } satisfies WebMCPModelContext,
      configurable: true,
      writable: true,
    });

    const adapter = detectRuntimeAdapter({ allowLegacyNavigatorFallback: true });
    expect(adapter).not.toBeNull();
    expect(adapter?.kind).toBe("document-model-context");

    const controller = new AbortController();
    const descriptor = createSampleDescriptor();
    await adapter?.registerTool(descriptor, controller.signal);

    expect(docRegister).toHaveBeenCalledTimes(1);
    expect(winRegister).not.toHaveBeenCalled();
    expect(navRegister).not.toHaveBeenCalled();

    const [payload, options] = docRegister.mock.calls[0] as unknown as [
      WebMCPBrowserToolDescriptor,
      { signal?: AbortSignal },
    ];
    expect(payload.name).toBe("export_invoices");
    expect(payload.title).toBe("Export Invoices");
    expect(payload.description).toBe("Export invoices as CSV");
    expect(payload.inputSchema).toEqual(descriptor.inputSchema);
    expect(payload.outputSchema).toEqual(descriptor.outputSchema);
    expect(payload.annotations).toEqual(descriptor.annotations);
    expect(options).toEqual({ signal: controller.signal });
  });

  it("omits undefined optional properties on document.modelContext payloads", async () => {
    const docRegister = vi.fn(async () => undefined);
    document.modelContext = { registerTool: docRegister };

    const adapter = detectRuntimeAdapter();
    const controller = new AbortController();
    await adapter?.registerTool(
      createSampleDescriptor({
        title: undefined,
        outputSchema: undefined,
        annotations: undefined,
      }),
      controller.signal
    );

    const [payload] = docRegister.mock.calls[0] as unknown as [
      WebMCPBrowserToolDescriptor,
    ];
    expect("title" in payload).toBe(false);
    expect("outputSchema" in payload).toBe(false);
    expect("annotations" in payload).toBe(false);
  });

  it("detects window.toolManager and maps descriptor into naturalLanguageProperties", async () => {
    const winRegister = vi.fn(async () => undefined);
    const navRegister = vi.fn<WebMCPModelContext["registerTool"]>(
      async () => undefined
    );

    window.toolManager = { registerTool: winRegister } satisfies WebMCPToolManager;
    Object.defineProperty(navigator, "modelContext", {
      value: { registerTool: navRegister } satisfies WebMCPModelContext,
      configurable: true,
      writable: true,
    });

    const adapter = detectRuntimeAdapter({ allowLegacyNavigatorFallback: true });
    expect(adapter).not.toBeNull();
    expect(adapter?.kind).toBe("window-tool-manager");

    const controller = new AbortController();
    const descriptor = createSampleDescriptor();
    await adapter?.registerTool(descriptor, controller.signal);

    expect(winRegister).toHaveBeenCalledTimes(1);
    expect(navRegister).not.toHaveBeenCalled();

    const [payload, options] = winRegister.mock.calls[0] as unknown as [
      WebMCPToolManagerToolDescriptor,
      { signal?: AbortSignal },
    ];
    expect(payload.name).toBe("export_invoices");
    expect(payload.naturalLanguageProperties).toEqual({
      title: "Export Invoices",
      description: "Export invoices as CSV",
      inputSchema: descriptor.inputSchema,
      outputSchema: descriptor.outputSchema,
      annotations: descriptor.annotations,
    });
    expect(options).toEqual({ signal: controller.signal });
  });

  it("ignores legacy navigator.modelContext by default and enables it only when opted in", async () => {
    const navRegister = vi.fn<WebMCPModelContext["registerTool"]>(
      async () => undefined
    );
    Object.defineProperty(navigator, "modelContext", {
      value: { registerTool: navRegister } satisfies WebMCPModelContext,
      configurable: true,
      writable: true,
    });

    expect(detectRuntimeAdapter()).toBeNull();
    expect(detectRuntimeAdapter({ allowLegacyNavigatorFallback: false })).toBeNull();
    expect(navRegister).not.toHaveBeenCalled();

    const legacyAdapter = detectRuntimeAdapter({
      allowLegacyNavigatorFallback: true,
    });
    expect(legacyAdapter).not.toBeNull();
    expect(legacyAdapter?.kind).toBe("legacy-navigator");

    const controller = new AbortController();
    await legacyAdapter?.registerTool(createSampleDescriptor(), controller.signal);
    expect(navRegister).toHaveBeenCalledTimes(1);
    expect(navRegister.mock.calls[0]?.[1]).toEqual({ signal: controller.signal });
  });

  it("normalizes nullish invocation inputs to {} and falls back to registration signal", async () => {
    const executeSpy = vi.fn(async (input: unknown, ctx: { signal: AbortSignal }) => ({
      input,
      signal: ctx.signal,
    }));
    const docRegister = vi.fn(async () => undefined);
    document.modelContext = { registerTool: docRegister };

    const adapter = detectRuntimeAdapter();
    const regController = new AbortController();
    await adapter?.registerTool(
      createSampleDescriptor({ execute: executeSpy }),
      regController.signal
    );

    const [payload] = docRegister.mock.calls[0] as unknown as [
      WebMCPBrowserToolDescriptor,
    ];

    // Undefined input + omitted context -> {} and registration signal
    await payload.execute(undefined);
    expect(executeSpy).toHaveBeenLastCalledWith({}, { signal: regController.signal });

    // Null input + explicit invocation signal -> {} and invocation signal
    const invokeController = new AbortController();
    await payload.execute(null, { signal: invokeController.signal });
    expect(executeSpy).toHaveBeenLastCalledWith(
      {},
      { signal: invokeController.signal }
    );

    // Non-nullish input passed through untouched
    await payload.execute({ format: "csv" }, { signal: invokeController.signal });
    expect(executeSpy).toHaveBeenLastCalledWith(
      { format: "csv" },
      { signal: invokeController.signal }
    );
  });
});

describe("combineAbortSignals", () => {
  it("handles zero and single signals cleanly", () => {
    const empty = combineAbortSignals(undefined, undefined);
    expect(empty.signal.aborted).toBe(false);
    empty.cleanup();

    const c1 = new AbortController();
    const single = combineAbortSignals(c1.signal, undefined);
    expect(single.signal).toBe(c1.signal);
    single.cleanup();
  });

  it("combines multiple signals via native AbortSignal.any when available", () => {
    const c1 = new AbortController();
    const c2 = new AbortController();

    const { signal, cleanup } = combineAbortSignals(c1.signal, c2.signal);
    expect(signal.aborted).toBe(false);

    c2.abort("user_cancelled");
    expect(signal.aborted).toBe(true);
    expect(signal.reason).toBe("user_cancelled");
    cleanup();
  });

  it("falls back cleanly to event listeners when AbortSignal.any is unavailable", () => {
    const originalAny = AbortSignal.any;
    Object.defineProperty(AbortSignal, "any", {
      value: undefined,
      configurable: true,
      writable: true,
    });

    try {
      // Case 1: Already-aborted signal propagates immediately with reason
      const preAborted = new AbortController();
      preAborted.abort("already_done");
      const active = new AbortController();
      const immediate = combineAbortSignals(active.signal, preAborted.signal);
      expect(immediate.signal.aborted).toBe(true);
      expect(immediate.signal.reason).toBe("already_done");
      immediate.cleanup();

      // Case 2: Aborting one signal aborts combined signal and detaches listeners
      const c1 = new AbortController();
      const c2 = new AbortController();
      const removeSpy1 = vi.spyOn(c1.signal, "removeEventListener");
      const removeSpy2 = vi.spyOn(c2.signal, "removeEventListener");

      const combined = combineAbortSignals(c1.signal, c2.signal);
      expect(combined.signal.aborted).toBe(false);

      c1.abort("unmounted");
      expect(combined.signal.aborted).toBe(true);
      expect(combined.signal.reason).toBe("unmounted");
      expect(removeSpy1).toHaveBeenCalledTimes(1);
      expect(removeSpy2).toHaveBeenCalledTimes(1);

      // Case 3: Manual cleanup detaches listeners without aborting combined signal
      const c3 = new AbortController();
      const c4 = new AbortController();
      const removeSpy3 = vi.spyOn(c3.signal, "removeEventListener");
      const removeSpy4 = vi.spyOn(c4.signal, "removeEventListener");

      const cleanable = combineAbortSignals(c3.signal, c4.signal);
      cleanable.cleanup();
      expect(removeSpy3).toHaveBeenCalledTimes(1);
      expect(removeSpy4).toHaveBeenCalledTimes(1);

      c3.abort("after_cleanup");
      expect(cleanable.signal.aborted).toBe(false);
    } finally {
      Object.defineProperty(AbortSignal, "any", {
        value: originalAny,
        configurable: true,
        writable: true,
      });
    }
  });
});

function getNodeEnvHolder(): { NODE_ENV?: string } {
  const proc = (globalThis as { process?: { env?: { NODE_ENV?: string } } })
    .process;
  if (!proc?.env) {
    throw new Error("Expected process.env in Vitest runtime");
  }
  return proc.env;
}

describe("RuntimeAdapter.waitForToolsUntil", () => {
  it("is a silent no-op when waitForToolsUntil is absent in dev and production", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const env = getNodeEnvHolder();
    const originalNodeEnv = env.NODE_ENV;

    try {
      document.modelContext = { registerTool: vi.fn(async () => undefined) };
      const adapter = detectRuntimeAdapter()!;

      env.NODE_ENV = "development";
      expect(() => adapter.waitForToolsUntil(Promise.resolve())).not.toThrow();

      env.NODE_ENV = "production";
      expect(() => adapter.waitForToolsUntil(Promise.resolve())).not.toThrow();

      expect(warnSpy).not.toHaveBeenCalled();
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      env.NODE_ENV = originalNodeEnv;
    }
  });

  it("invokes waitForToolsUntil bound to the host target across all runtime kinds", () => {
    const seenDoc: Array<{ ctx: unknown; promise: Promise<unknown> }> = [];
    const docTarget: WebMCPModelContext = {
      registerTool: vi.fn(async () => undefined),
      waitForToolsUntil(this: unknown, promise: Promise<unknown>) {
        if (this !== docTarget) {
          throw new TypeError("Illegal invocation");
        }
        seenDoc.push({ ctx: this, promise });
      },
    };
    document.modelContext = docTarget;

    const p1 = Promise.resolve();
    const docAdapter = detectRuntimeAdapter()!;
    docAdapter.waitForToolsUntil(p1);
    expect(seenDoc).toEqual([{ ctx: docTarget, promise: p1 }]);

    delete document.modelContext;

    const seenWin: Array<{ ctx: unknown; promise: Promise<unknown> }> = [];
    const winTarget: WebMCPToolManager = {
      registerTool: vi.fn(async () => undefined),
      waitForToolsUntil(this: unknown, promise: Promise<unknown>) {
        if (this !== winTarget) {
          throw new TypeError("Illegal invocation");
        }
        seenWin.push({ ctx: this, promise });
      },
    };
    window.toolManager = winTarget;

    const p2 = Promise.resolve();
    const winAdapter = detectRuntimeAdapter()!;
    winAdapter.waitForToolsUntil(p2);
    expect(seenWin).toEqual([{ ctx: winTarget, promise: p2 }]);

    delete window.toolManager;

    const seenNav: Array<{ ctx: unknown; promise: Promise<unknown> }> = [];
    const navTarget: WebMCPModelContext = {
      registerTool: vi.fn(async () => undefined),
      waitForToolsUntil(this: unknown, promise: Promise<unknown>) {
        if (this !== navTarget) {
          throw new TypeError("Illegal invocation");
        }
        seenNav.push({ ctx: this, promise });
      },
    };
    Object.defineProperty(navigator, "modelContext", {
      value: navTarget,
      configurable: true,
      writable: true,
    });

    const p3 = Promise.resolve();
    const navAdapter = detectRuntimeAdapter({
      allowLegacyNavigatorFallback: true,
    })!;
    navAdapter.waitForToolsUntil(p3);
    expect(seenNav).toEqual([{ ctx: navTarget, promise: p3 }]);
  });

  it("emits dev-only console.warn on synchronous throw and stays silent in production", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const env = getNodeEnvHolder();
    const originalNodeEnv = env.NODE_ENV;

    try {
      document.modelContext = {
        registerTool: vi.fn(async () => undefined),
        waitForToolsUntil() {
          throw new Error("sync wait boom");
        },
      };
      const adapter = detectRuntimeAdapter()!;

      env.NODE_ENV = "development";
      expect(() => adapter.waitForToolsUntil(Promise.resolve())).not.toThrow();
      expect(warnSpy).toHaveBeenCalledTimes(1);

      warnSpy.mockClear();
      env.NODE_ENV = "production";
      expect(() => adapter.waitForToolsUntil(Promise.resolve())).not.toThrow();
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      env.NODE_ENV = originalNodeEnv;
    }
  });

  it("emits dev-only console.warn on async rejection and stays silent in production without unhandled rejections", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const env = getNodeEnvHolder();
    const originalNodeEnv = env.NODE_ENV;

    try {
      document.modelContext = {
        registerTool: vi.fn(async () => undefined),
        waitForToolsUntil() {
          return Promise.reject(new Error("async wait boom"));
        },
      };
      const adapter = detectRuntimeAdapter()!;

      env.NODE_ENV = "development";
      adapter.waitForToolsUntil(Promise.resolve());
      await Promise.resolve();
      await Promise.resolve();
      expect(warnSpy).toHaveBeenCalledTimes(1);

      warnSpy.mockClear();
      env.NODE_ENV = "production";
      adapter.waitForToolsUntil(Promise.resolve());
      await Promise.resolve();
      await Promise.resolve();
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      env.NODE_ENV = originalNodeEnv;
    }
  });
});
