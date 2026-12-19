import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  WebMCPProvider,
  useWebMCPContext,
  useWebMCPTool,
  type JsonSchemaObject,
  type ToolErrorEvent,
  type WebMCPBrowserToolDescriptor,
} from "../src/index.js";

function installMockModelContext(options?: {
  onRegister?: (
    tool: WebMCPBrowserToolDescriptor,
    signal?: AbortSignal
  ) => Promise<void>;
}) {
  const registry = new Map<
    string,
    { tool: WebMCPBrowserToolDescriptor; signal?: AbortSignal }
  >();
  const signals: Array<AbortSignal | undefined> = [];

  const registerTool = vi.fn(
    async (
      tool: WebMCPBrowserToolDescriptor,
      regOptions?: { signal?: AbortSignal }
    ) => {
      const signal = regOptions?.signal;
      signals.push(signal);
      if (options?.onRegister) {
        await options.onRegister(tool, signal);
      }
      if (!signal?.aborted) {
        registry.set(tool.name, { tool, signal });
        signal?.addEventListener(
          "abort",
          () => {
            if (registry.get(tool.name)?.signal === signal) {
              registry.delete(tool.name);
            }
          },
          { once: true }
        );
      }
      return undefined;
    }
  );

  document.modelContext = { registerTool };
  return { registry, registerTool, signals };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete document.modelContext;
  delete window.toolManager;
  for (const el of document.querySelectorAll("dialog")) {
    el.remove();
  }
});

describe("useWebMCPTool — lifecycle, StrictMode, closures, handover, and standalone", () => {
  it("registers on mount, returns plain JSON passthrough, and aborts signal on unmount", async () => {
    const { registry, registerTool, signals } = installMockModelContext();

    function ExportTool() {
      const { isRegistered, isSupported } = useWebMCPTool({
        name: "export_invoices",
        title: "Export Invoices",
        description: "Export invoices as CSV",
        inputSchema: z.object({
          format: z.enum(["csv", "json"]).describe("Export format"),
        }),
        annotations: { readOnlyHint: true },
        execute: async ({ format }) => ({
          exportedCount: 12,
          format,
          status: "ok",
        }),
      });
      return (
        <div>
          <span data-testid="reg">{String(isRegistered)}</span>
          <span data-testid="sup">{String(isSupported)}</span>
        </div>
      );
    }

    const { unmount } = render(
      <WebMCPProvider>
        <ExportTool />
      </WebMCPProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId("reg").textContent).toBe("true");
    });
    expect(screen.getByTestId("sup").textContent).toBe("true");
    expect(registerTool).toHaveBeenCalledTimes(1);
    expect(registry.has("export_invoices")).toBe(true);

    const output = await registry
      .get("export_invoices")!
      .tool.execute({ format: "csv" }, { signal: new AbortController().signal });
    expect(output).toEqual({ exportedCount: 12, format: "csv", status: "ok" });

    unmount();
    expect(signals[0]?.aborted).toBe(true);
    expect(registry.has("export_invoices")).toBe(false);
  });

  it("handles React StrictMode double-mount cleanly with exactly one active registration", async () => {
    const { registry, registerTool, signals } = installMockModelContext();

    function StrictTool() {
      const { isRegistered } = useWebMCPTool({
        name: "strict_tool",
        description: "StrictMode test tool",
        execute: async () => ({ ok: true }),
      });
      return <span data-testid="strict-reg">{String(isRegistered)}</span>;
    }

    const { unmount } = render(
      <StrictMode>
        <WebMCPProvider>
          <StrictTool />
        </WebMCPProvider>
      </StrictMode>
    );

    await waitFor(() => {
      expect(screen.getByTestId("strict-reg").textContent).toBe("true");
    });

    expect(registry.size).toBe(1);
    expect(registry.has("strict_tool")).toBe(true);
    expect(registerTool.mock.calls.length).toBeGreaterThanOrEqual(1);
    // Any earlier mount signals must be aborted, while the active one is live
    const activeSig = registry.get("strict_tool")!.signal;
    expect(activeSig?.aborted).toBe(false);
    for (const sig of signals) {
      if (sig !== activeSig) {
        expect(sig?.aborted).toBe(true);
      }
    }

    unmount();
    expect(registry.size).toBe(0);
  });

  it("aborts in-flight registerTool cleanly if component unmounts before settlement", async () => {
    let resolvePending!: () => void;
    const { registry, signals } = installMockModelContext({
      onRegister: () =>
        new Promise<void>((resolve) => {
          resolvePending = resolve;
        }),
    });

    function SlowTool() {
      useWebMCPTool({
        name: "slow_mount_tool",
        description: "Slow mount",
        execute: async () => ({}),
      });
      return null;
    }

    const { unmount } = render(
      <WebMCPProvider>
        <SlowTool />
      </WebMCPProvider>
    );

    await waitFor(() => {
      expect(signals.length).toBe(1);
    });

    // Unmount while registerTool is still pending
    unmount();
    expect(signals[0]?.aborted).toBe(true);

    // Settle the pending browser promise -> zero orphaned tools remain
    await act(async () => {
      resolvePending();
    });
    expect(registry.size).toBe(0);
  });

  it("reads latest React state without re-registering on inline schemas or closure changes", async () => {
    const { registry, registerTool } = installMockModelContext();

    function CounterTool() {
      const [count, setCount] = useState(1);
      useWebMCPTool({
        name: "read_counter",
        description: "Read current counter",
        // Fresh inline object on every render
        inputSchema: {
          type: "object",
          properties: { multiplier: { type: "number" } },
        },
        execute: async (input: { multiplier?: number }) => ({
          value: count * (input.multiplier ?? 1),
        }),
      });
      return (
        <button type="button" onClick={() => setCount((c) => c + 1)}>
          Count: {count}
        </button>
      );
    }

    render(
      <WebMCPProvider>
        <CounterTool />
      </WebMCPProvider>
    );

    await waitFor(() => {
      expect(registry.has("read_counter")).toBe(true);
    });
    expect(registerTool).toHaveBeenCalledTimes(1);

    // Re-render twice updating React state
    fireEvent.click(screen.getByRole("button"));
    fireEvent.click(screen.getByRole("button"));
    expect(screen.getByRole("button").textContent).toBe("Count: 3");

    // Zero re-registration thrashing
    expect(registerTool).toHaveBeenCalledTimes(1);

    const res = await registry
      .get("read_counter")!
      .tool.execute({ multiplier: 10 }, { signal: new AbortController().signal });
    expect(res).toEqual({ value: 30 });
  });

  it("re-registers when description/schema changes and toggles cleanly with enabled flag", async () => {
    const { registry, registerTool, signals } = installMockModelContext();

    function DynamicTool({
      desc,
      enabled,
    }: {
      desc: string;
      enabled: boolean;
    }) {
      const { isRegistered } = useWebMCPTool({
        name: "dynamic_tool",
        description: desc,
        enabled,
        execute: async () => ({ desc }),
      });
      return <span data-testid="dyn-reg">{String(isRegistered)}</span>;
    }

    const { rerender } = render(
      <WebMCPProvider>
        <DynamicTool desc="Version 1" enabled={true} />
      </WebMCPProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId("dyn-reg").textContent).toBe("true");
    });
    expect(registerTool).toHaveBeenCalledTimes(1);

    // Update description -> aborts v1, registers v2
    rerender(
      <WebMCPProvider>
        <DynamicTool desc="Version 2" enabled={true} />
      </WebMCPProvider>
    );
    await waitFor(() => {
      expect(registerTool).toHaveBeenCalledTimes(2);
    });
    expect(signals[0]?.aborted).toBe(true);
    expect(registry.get("dynamic_tool")?.tool.description).toBe("Version 2");

    // Disable -> aborts v2
    rerender(
      <WebMCPProvider>
        <DynamicTool desc="Version 2" enabled={false} />
      </WebMCPProvider>
    );
    await waitFor(() => {
      expect(screen.getByTestId("dyn-reg").textContent).toBe("false");
    });
    expect(signals[1]?.aborted).toBe(true);
    expect(registry.has("dynamic_tool")).toBe(false);

    // Re-enable -> registers fresh v3
    rerender(
      <WebMCPProvider>
        <DynamicTool desc="Version 2" enabled={true} />
      </WebMCPProvider>
    );
    await waitFor(() => {
      expect(registerTool).toHaveBeenCalledTimes(3);
    });
    expect(registry.has("dynamic_tool")).toBe(true);
  });

  it("supports router-agnostic route handover and rejects simultaneous active duplicates", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { registry } = installMockModelContext();
    const errors: ToolErrorEvent[] = [];

    function ViewTool({
      label,
      toolName,
    }: {
      label: string;
      toolName: string;
    }) {
      const { error } = useWebMCPTool({
        name: toolName,
        description: `View ${label}`,
        execute: async () => ({ view: label }),
      });
      return (
        <span data-testid={`err-${label}`}>{error?.category ?? "none"}</span>
      );
    }

    function RouteHost({
      route,
      showDuplicate,
    }: {
      route: "A" | "B";
      showDuplicate: boolean;
    }) {
      const ctx = useWebMCPContext();
      return (
        <div>
          <span data-testid="active-tools">{ctx.activeTools.join(",")}</span>
          {route === "A" ? (
            <ViewTool key="view-a" label="A" toolName="filter_table" />
          ) : (
            <ViewTool key="view-b" label="B" toolName="filter_table" />
          )}
          {showDuplicate && (
            <ViewTool key="dup" label="DUP" toolName="filter_table" />
          )}
        </div>
      );
    }

    const { rerender } = render(
      <WebMCPProvider onToolError={(err) => { errors.push(err); }}>
        <RouteHost route="A" showDuplicate={false} />
      </WebMCPProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId("active-tools").textContent).toBe(
        "filter_table"
      );
    });
    expect(
      await registry
        .get("filter_table")!
        .tool.execute({}, { signal: new AbortController().signal })
    ).toEqual({ view: "A" });

    // Mount simultaneous duplicate -> rejected, original A stays intact
    rerender(
      <WebMCPProvider onToolError={(err) => { errors.push(err); }}>
        <RouteHost route="A" showDuplicate={true} />
      </WebMCPProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId("err-DUP").textContent).toBe(
        "duplicate_registration"
      );
    });
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(errors.some((e) => e.category === "duplicate_registration")).toBe(
      true
    );

    // Unmount duplicate -> View A remains active
    rerender(
      <WebMCPProvider onToolError={(err) => { errors.push(err); }}>
        <RouteHost route="A" showDuplicate={false} />
      </WebMCPProvider>
    );
    expect(registry.has("filter_table")).toBe(true);

    // Route handover A -> B
    rerender(
      <WebMCPProvider onToolError={(err) => { errors.push(err); }}>
        <RouteHost route="B" showDuplicate={false} />
      </WebMCPProvider>
    );

    await waitFor(async () => {
      const res = await registry
        .get("filter_table")
        ?.tool.execute({}, { signal: new AbortController().signal });
      expect(res).toEqual({ view: "B" });
    });
  });

  it("reports schema_invalid on initial mount under WebMCPProvider without crashing or registering", async () => {
    const { registerTool } = installMockModelContext();
    const errors: ToolErrorEvent[] = [];

    const cyclic: Record<string, unknown> = { type: "object" };
    cyclic.self = cyclic;

    function InvalidSchemaTool() {
      const { isRegistered, error } = useWebMCPTool({
        name: "bad_schema_tool",
        description: "Has circular schema",
        inputSchema: cyclic as JsonSchemaObject,
        execute: async () => ({}),
      });
      return (
        <div>
          <span data-testid="bad-reg">{String(isRegistered)}</span>
          <span data-testid="bad-err">{error?.category ?? "none"}</span>
        </div>
      );
    }

    render(
      <WebMCPProvider onToolError={(err) => { errors.push(err); }}>
        <InvalidSchemaTool />
      </WebMCPProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId("bad-err").textContent).toBe("schema_invalid");
    });
    expect(screen.getByTestId("bad-reg").textContent).toBe("false");
    expect(registerTool).not.toHaveBeenCalled();
    expect(errors).toHaveLength(1);
    expect(errors[0]?.category).toBe("schema_invalid");
  });

  it("reports schema_invalid only once under React StrictMode", async () => {
    const { registerTool } = installMockModelContext();
    const errors: ToolErrorEvent[] = [];

    const cyclic: Record<string, unknown> = { type: "object" };
    cyclic.self = cyclic;

    function StrictInvalidTool() {
      const { error } = useWebMCPTool({
        name: "strict_bad_schema_tool",
        description: "Has circular schema",
        inputSchema: cyclic as JsonSchemaObject,
        execute: async () => ({}),
      });
      return <span data-testid="strict-bad-err">{error?.category ?? "none"}</span>;
    }

    render(
      <StrictMode>
        <WebMCPProvider onToolError={(err) => { errors.push(err); }}>
          <StrictInvalidTool />
        </WebMCPProvider>
      </StrictMode>
    );

    await waitFor(() => {
      expect(screen.getByTestId("strict-bad-err").textContent).toBe(
        "schema_invalid"
      );
    });
    expect(registerTool).not.toHaveBeenCalled();
    expect(errors).toHaveLength(1);
    expect(errors[0]?.category).toBe("schema_invalid");
  });

  it("works standalone without <WebMCPProvider> and uses imperative <dialog> for requireConfirm", async () => {
    const { registry } = installMockModelContext();

    function StandaloneTool() {
      const { isRegistered, isSupported } = useWebMCPTool({
        name: "standalone_delete",
        description: "Delete item standalone",
        requireConfirm: { title: "Delete Standalone?" },
        execute: async () => ({ deleted: true }),
      });
      return (
        <div>
          <span data-testid="sa-reg">{String(isRegistered)}</span>
          <span data-testid="sa-sup">{String(isSupported)}</span>
        </div>
      );
    }

    render(<StandaloneTool />);

    await waitFor(() => {
      expect(screen.getByTestId("sa-reg").textContent).toBe("true");
    });
    expect(screen.getByTestId("sa-sup").textContent).toBe("true");
    expect(
      registry.get("standalone_delete")?.tool.annotations?.consequentialHint
    ).toBe(true);

    // Invoke tool -> imperative <dialog> opens
    const invocation = registry
      .get("standalone_delete")!
      .tool.execute({}, { signal: new AbortController().signal });

    await waitFor(() => {
      expect(
        document.querySelector('dialog[data-webmcp-confirm-dialog="imperative"]')
      ).not.toBeNull();
    });

    const dialog = document.querySelector(
      'dialog[data-webmcp-confirm-dialog="imperative"]'
    )!;
    const confirmBtn = Array.from(dialog.querySelectorAll("button")).find(
      (b) => b.textContent === "Confirm"
    );
    act(() => {
      confirmBtn?.click();
    });

    expect(await invocation).toEqual({ deleted: true });
    expect(document.querySelector("dialog")).toBeNull();
  });
});

interface TrackedWaitEntry {
  readonly index: number;
  readonly promise: Promise<unknown>;
  settled: boolean;
  rejected: boolean;
}

function getNodeEnvHolder(): { NODE_ENV?: string } {
  const proc = (globalThis as { process?: { env?: { NODE_ENV?: string } } })
    .process;
  if (!proc?.env) {
    throw new Error("Expected process.env in Vitest runtime");
  }
  return proc.env;
}

function installReadinessMockModelContext(options?: {
  onRegister?: (
    tool: WebMCPBrowserToolDescriptor,
    signal?: AbortSignal
  ) => Promise<void>;
  waitForToolsUntilImpl?: (promise: Promise<unknown>) => Promise<unknown> | void;
  omitWaitForToolsUntil?: boolean;
}) {
  const registry = new Map<
    string,
    { tool: WebMCPBrowserToolDescriptor; signal?: AbortSignal }
  >();
  const signals: Array<AbortSignal | undefined> = [];
  const events: string[] = [];
  const tracked: TrackedWaitEntry[] = [];
  let openCount = 0;

  const registerTool = vi.fn(
    async (
      tool: WebMCPBrowserToolDescriptor,
      regOptions?: { signal?: AbortSignal }
    ) => {
      events.push(`registerTool:${tool.name}`);
      const signal = regOptions?.signal;
      signals.push(signal);
      if (options?.onRegister) {
        await options.onRegister(tool, signal);
      }
      if (!signal?.aborted) {
        registry.set(tool.name, { tool, signal });
        signal?.addEventListener(
          "abort",
          () => {
            if (registry.get(tool.name)?.signal === signal) {
              registry.delete(tool.name);
            }
          },
          { once: true }
        );
      }
      return undefined;
    }
  );

  const waitForToolsUntil = vi.fn((promise: Promise<unknown>) => {
    const index = tracked.length;
    const entry: TrackedWaitEntry = {
      index,
      promise,
      settled: false,
      rejected: false,
    };
    tracked.push(entry);
    openCount += 1;
    events.push(`wait:enlist:${index}:open=${openCount}`);

    promise.then(
      () => {
        entry.settled = true;
        openCount -= 1;
        events.push(`wait:resolve:${index}:open=${openCount}`);
      },
      () => {
        entry.settled = true;
        entry.rejected = true;
        openCount -= 1;
        events.push(`wait:reject:${index}:open=${openCount}`);
      }
    );

    if (options?.waitForToolsUntilImpl) {
      return options.waitForToolsUntilImpl(promise);
    }
    return undefined;
  });

  document.modelContext = options?.omitWaitForToolsUntil
    ? { registerTool }
    : { registerTool, waitForToolsUntil };

  return {
    registry,
    registerTool,
    waitForToolsUntil,
    signals,
    tracked,
    events,
    getOpenCount: () => openCount,
  };
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("useWebMCPTool — waitForToolsUntil automatic readiness & independent pending", () => {
  it("signals in-flight registerTool readiness immediately and resolves on settlement", async () => {
    let resolveRegister!: () => void;
    const mock = installReadinessMockModelContext({
      onRegister: () =>
        new Promise<void>((resolve) => {
          resolveRegister = resolve;
        }),
    });

    function AsyncRegisterTool() {
      const { isRegistered } = useWebMCPTool({
        name: "async_ready_tool",
        description: "Async registration tool",
        execute: async () => ({ ok: true }),
      });
      return <span data-testid="async-reg">{String(isRegistered)}</span>;
    }

    render(<AsyncRegisterTool />);

    await waitFor(() => {
      expect(mock.registerTool).toHaveBeenCalledTimes(1);
    });
    expect(mock.waitForToolsUntil).toHaveBeenCalledTimes(1);
    expect(mock.tracked[0]?.settled).toBe(false);
    expect(screen.getByTestId("async-reg").textContent).toBe("false");

    await act(async () => {
      resolveRegister();
    });

    await waitFor(() => {
      expect(screen.getByTestId("async-reg").textContent).toBe("true");
    });
    await flushMicrotasks();
    expect(mock.tracked[0]?.settled).toBe(true);
    expect(mock.tracked[0]?.rejected).toBe(false);
  });

  it("resolves readiness promise cleanly when registerTool rejects or aborts on unmount", async () => {
    // Case 1: registerTool rejects
    const errors: ToolErrorEvent[] = [];
    let rejectRegister!: (err: Error) => void;
    const mockReject = installReadinessMockModelContext({
      onRegister: () =>
        new Promise<void>((_resolve, reject) => {
          rejectRegister = reject;
        }),
    });

    function FailingTool() {
      const { error } = useWebMCPTool({
        name: "failing_register_tool",
        description: "Rejects registration",
        execute: async () => ({}),
      });
      return <span data-testid="fail-err">{error?.category ?? "none"}</span>;
    }

    const first = render(
      <WebMCPProvider onToolError={(err) => { errors.push(err); }}>
        <FailingTool />
      </WebMCPProvider>
    );

    await waitFor(() => {
      expect(mockReject.waitForToolsUntil).toHaveBeenCalledTimes(1);
    });
    expect(mockReject.tracked[0]?.settled).toBe(false);

    await act(async () => {
      rejectRegister(new Error("browser register failed"));
    });

    await waitFor(() => {
      expect(screen.getByTestId("fail-err").textContent).toBe("execution_error");
    });
    await flushMicrotasks();
    expect(mockReject.tracked[0]?.settled).toBe(true);
    expect(mockReject.tracked[0]?.rejected).toBe(false);
    expect(errors).toHaveLength(1);
    first.unmount();

    // Case 2: unmount aborts in-flight registerTool
    const mockAbort = installReadinessMockModelContext({
      onRegister: () => new Promise<void>(() => {}),
    });

    function HangingTool() {
      useWebMCPTool({
        name: "hanging_register_tool",
        description: "Never settles",
        execute: async () => ({}),
      });
      return null;
    }

    const second = render(<HangingTool />);
    await waitFor(() => {
      expect(mockAbort.waitForToolsUntil).toHaveBeenCalledTimes(1);
    });
    expect(mockAbort.tracked[0]?.settled).toBe(false);

    second.unmount();
    await flushMicrotasks();
    expect(mockAbort.tracked[0]?.settled).toBe(true);
    expect(mockAbort.tracked[0]?.rejected).toBe(false);
  });

  it("reuses a single pending promise across steady pending: true re-renders and resolves on false", async () => {
    const mock = installReadinessMockModelContext();

    function PendingTool({
      pending,
      tick,
    }: {
      pending: boolean;
      tick: number;
    }) {
      useWebMCPTool({
        name: "pending_single_promise",
        description: "Pending test",
        enabled: false,
        pending,
        execute: async () => ({ tick }),
      });
      return <span data-testid="tick">{tick}</span>;
    }

    const { rerender } = render(<PendingTool pending={true} tick={1} />);

    await waitFor(() => {
      expect(mock.waitForToolsUntil).toHaveBeenCalledTimes(1);
    });
    expect(mock.registerTool).not.toHaveBeenCalled();
    expect(mock.tracked[0]?.settled).toBe(false);

    // Steady pending: true re-renders must NOT create additional promises
    rerender(<PendingTool pending={true} tick={2} />);
    rerender(<PendingTool pending={true} tick={3} />);
    await flushMicrotasks();

    expect(mock.waitForToolsUntil).toHaveBeenCalledTimes(1);
    expect(mock.tracked[0]?.settled).toBe(false);

    // Flipping pending -> false resolves immediately without registering
    rerender(<PendingTool pending={false} tick={4} />);
    await flushMicrotasks();

    expect(mock.tracked[0]?.settled).toBe(true);
    expect(mock.tracked[0]?.rejected).toBe(false);
    expect(mock.registerTool).not.toHaveBeenCalled();
  });

  it("performs zero-gap handover from { pending: true, enabled: false } to { pending: false, enabled: true }", async () => {
    let resolveRegister!: () => void;
    const mock = installReadinessMockModelContext({
      onRegister: () =>
        new Promise<void>((resolve) => {
          resolveRegister = resolve;
        }),
    });

    function HandoverTool({
      pending,
      enabled,
    }: {
      pending: boolean;
      enabled: boolean;
    }) {
      const { isRegistered } = useWebMCPTool({
        name: "handover_tool",
        description: "Zero-gap handover tool",
        pending,
        enabled,
        execute: async () => ({ ok: true }),
      });
      return <span data-testid="handover-reg">{String(isRegistered)}</span>;
    }

    const { rerender } = render(
      <HandoverTool pending={true} enabled={false} />
    );

    await waitFor(() => {
      expect(mock.waitForToolsUntil).toHaveBeenCalledTimes(1);
    });
    expect(mock.registerTool).not.toHaveBeenCalled();
    expect(mock.tracked[0]?.settled).toBe(false);

    // Transition in one update: { pending: true, enabled: false } -> { pending: false, enabled: true }
    rerender(<HandoverTool pending={false} enabled={true} />);
    await flushMicrotasks();

    // New registration promise (index 1) and registerTool MUST start before pending promise (index 0) resolves
    expect(mock.waitForToolsUntil).toHaveBeenCalledTimes(2);
    expect(mock.registerTool).toHaveBeenCalledTimes(1);
    expect(mock.tracked[0]?.settled).toBe(true);
    expect(mock.tracked[1]?.settled).toBe(false);

    const enlistRegIdx = mock.events.findIndex((e) =>
      e.startsWith("wait:enlist:1:")
    );
    const registerCallIdx = mock.events.findIndex(
      (e) => e === "registerTool:handover_tool"
    );
    const resolvePendingIdx = mock.events.findIndex((e) =>
      e.startsWith("wait:resolve:0:")
    );

    expect(enlistRegIdx).toBeGreaterThan(0);
    expect(registerCallIdx).toBeGreaterThan(0);
    expect(resolvePendingIdx).toBeGreaterThan(enlistRegIdx);
    expect(resolvePendingIdx).toBeGreaterThan(registerCallIdx);
    // When pending promise (0) resolved, open count was still 1 (never dropped to 0!)
    expect(mock.events[resolvePendingIdx]).toBe("wait:resolve:0:open=1");

    // Settle registration -> second readiness promise resolves cleanly
    await act(async () => {
      resolveRegister();
    });
    await waitFor(() => {
      expect(screen.getByTestId("handover-reg").textContent).toBe("true");
    });
    await flushMicrotasks();
    expect(mock.tracked[1]?.settled).toBe(true);
    expect(mock.getOpenCount()).toBe(0);
  });

  it("keeps { pending: true, enabled: true } independent so pending stays open after registerTool settles", async () => {
    const mock = installReadinessMockModelContext();

    function BothTrueTool({ pending }: { pending: boolean }) {
      const { isRegistered } = useWebMCPTool({
        name: "both_true_tool",
        description: "Enabled and pending simultaneously",
        enabled: true,
        pending,
        execute: async () => ({ ok: true }),
      });
      return <span data-testid="both-reg">{String(isRegistered)}</span>;
    }

    const { rerender } = render(<BothTrueTool pending={true} />);

    await waitFor(() => {
      expect(screen.getByTestId("both-reg").textContent).toBe("true");
    });
    await flushMicrotasks();

    // Both registration readiness (index 0) and pending readiness (index 1) were enlisted
    expect(mock.waitForToolsUntil).toHaveBeenCalledTimes(2);
    expect(mock.tracked[0]?.settled).toBe(true);
    expect(mock.tracked[1]?.settled).toBe(false);
    expect(mock.getOpenCount()).toBe(1);

    rerender(<BothTrueTool pending={false} />);
    await flushMicrotasks();

    expect(mock.tracked[1]?.settled).toBe(true);
    expect(mock.getOpenCount()).toBe(0);
  });

  it("handles rapid pending toggles (false -> true -> false -> true -> false) cleanly", async () => {
    const mock = installReadinessMockModelContext();

    function ToggleTool({ pending }: { pending: boolean }) {
      useWebMCPTool({
        name: "rapid_toggle_tool",
        description: "Rapid toggle tool",
        enabled: false,
        pending,
        execute: async () => ({}),
      });
      return null;
    }

    const { rerender } = render(<ToggleTool pending={false} />);
    await flushMicrotasks();
    expect(mock.waitForToolsUntil).toHaveBeenCalledTimes(0);

    rerender(<ToggleTool pending={true} />);
    await waitFor(() => {
      expect(mock.waitForToolsUntil).toHaveBeenCalledTimes(1);
    });
    expect(mock.tracked[0]?.settled).toBe(false);

    rerender(<ToggleTool pending={false} />);
    await flushMicrotasks();
    expect(mock.tracked[0]?.settled).toBe(true);

    rerender(<ToggleTool pending={true} />);
    await waitFor(() => {
      expect(mock.waitForToolsUntil).toHaveBeenCalledTimes(2);
    });
    expect(mock.tracked[1]?.settled).toBe(false);

    rerender(<ToggleTool pending={false} />);
    await flushMicrotasks();
    expect(mock.tracked[1]?.settled).toBe(true);
    expect(mock.getOpenCount()).toBe(0);
  });

  it("resolves pending readiness promise immediately on unmount", async () => {
    const mock = installReadinessMockModelContext();

    function UnmountPendingTool() {
      useWebMCPTool({
        name: "unmount_pending_tool",
        description: "Unmounts while pending",
        enabled: false,
        pending: true,
        execute: async () => ({}),
      });
      return null;
    }

    const { unmount } = render(<UnmountPendingTool />);
    await waitFor(() => {
      expect(mock.waitForToolsUntil).toHaveBeenCalledTimes(1);
    });
    expect(mock.tracked[0]?.settled).toBe(false);

    unmount();
    await flushMicrotasks();
    expect(mock.tracked[0]?.settled).toBe(true);
    expect(mock.getOpenCount()).toBe(0);
  });

  it("handles React StrictMode double-mount with pending: true without leaked promises", async () => {
    const mock = installReadinessMockModelContext();

    function StrictPendingChild({ pending }: { pending: boolean }) {
      useWebMCPTool({
        name: "strict_pending_tool",
        description: "StrictMode pending",
        enabled: false,
        pending,
        execute: async () => ({}),
      });
      return null;
    }

    function StrictHost({
      showChild,
      pending,
    }: {
      showChild: boolean;
      pending: boolean;
    }) {
      return (
        <StrictMode>
          <WebMCPProvider>
            {showChild ? <StrictPendingChild pending={pending} /> : null}
          </WebMCPProvider>
        </StrictMode>
      );
    }

    // Mount provider first so adapter is ready when StrictPendingChild mounts under StrictMode
    const { rerender, unmount } = render(
      <StrictHost showChild={false} pending={true} />
    );
    await flushMicrotasks();

    rerender(<StrictHost showChild={true} pending={true} />);
    await flushMicrotasks();

    // StrictMode ran mount -> cleanup (resolving first) -> remount (fresh open promise)
    expect(mock.waitForToolsUntil.mock.calls.length).toBeGreaterThanOrEqual(2);
    const lastIdx = mock.tracked.length - 1;
    for (let i = 0; i < lastIdx; i++) {
      expect(mock.tracked[i]?.settled).toBe(true);
    }
    expect(mock.tracked[lastIdx]?.settled).toBe(false);
    expect(mock.getOpenCount()).toBe(1);

    // Flip pending -> false resolves the active promise
    rerender(<StrictHost showChild={true} pending={false} />);
    await flushMicrotasks();
    expect(mock.tracked[lastIdx]?.settled).toBe(true);
    expect(mock.getOpenCount()).toBe(0);

    unmount();
  });

  it("isolates throwing/rejecting waitForToolsUntil faults (dev warn, prod silent, zero onToolError, zero delay)", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const env = getNodeEnvHolder();
    const originalNodeEnv = env.NODE_ENV;

    try {
      // 1. Absent waitForToolsUntil -> silent in dev & prod
      const absentMock = installReadinessMockModelContext({
        omitWaitForToolsUntil: true,
      });
      const absentErrors: ToolErrorEvent[] = [];

      function AbsentTool() {
        const { isRegistered } = useWebMCPTool({
          name: "absent_wait_tool",
          description: "No waitForToolsUntil",
          pending: true,
          enabled: true,
          execute: async () => ({ ok: true }),
        });
        return <span data-testid="absent-reg">{String(isRegistered)}</span>;
      }

      env.NODE_ENV = "development";
      const r0 = render(
        <WebMCPProvider onToolError={(err) => { absentErrors.push(err); }}>
          <AbsentTool />
        </WebMCPProvider>
      );
      await waitFor(() => {
        expect(screen.getByTestId("absent-reg").textContent).toBe("true");
      });
      expect(absentMock.registerTool).toHaveBeenCalledTimes(1);
      expect(warnSpy).not.toHaveBeenCalled();
      expect(errorSpy).not.toHaveBeenCalled();
      expect(absentErrors).toHaveLength(0);
      r0.unmount();

      // 2. Sync throw in dev -> console.warn, zero onToolError, registration succeeds
      const devErrors: ToolErrorEvent[] = [];
      installReadinessMockModelContext({
        waitForToolsUntilImpl: () => {
          throw new Error("host waitForToolsUntil sync error");
        },
      });

      function FaultTool({ toolName }: { toolName: string }) {
        const { isRegistered } = useWebMCPTool({
          name: toolName,
          description: "Fault isolation test",
          pending: true,
          enabled: true,
          execute: async () => ({ ok: true }),
        });
        return <span data-testid={`fault-${toolName}`}>{String(isRegistered)}</span>;
      }

      env.NODE_ENV = "development";
      const r1 = render(
        <WebMCPProvider onToolError={(err) => { devErrors.push(err); }}>
          <FaultTool toolName="dev_sync_fault" />
        </WebMCPProvider>
      );
      await waitFor(() => {
        expect(screen.getByTestId("fault-dev_sync_fault").textContent).toBe("true");
      });
      expect(warnSpy).toHaveBeenCalled();
      expect(devErrors).toHaveLength(0);
      r1.unmount();

      // 3. Async rejection in production -> zero console output, zero onToolError, registration succeeds
      warnSpy.mockClear();
      errorSpy.mockClear();
      const prodErrors: ToolErrorEvent[] = [];
      installReadinessMockModelContext({
        waitForToolsUntilImpl: () =>
          Promise.reject(new Error("host waitForToolsUntil async reject")),
      });

      env.NODE_ENV = "production";
      const r2 = render(
        <WebMCPProvider onToolError={(err) => { prodErrors.push(err); }}>
          <FaultTool toolName="prod_async_fault" />
        </WebMCPProvider>
      );
      await waitFor(() => {
        expect(screen.getByTestId("fault-prod_async_fault").textContent).toBe("true");
      });
      await flushMicrotasks();
      expect(warnSpy).not.toHaveBeenCalled();
      expect(errorSpy).not.toHaveBeenCalled();
      expect(prodErrors).toHaveLength(0);
      r2.unmount();
    } finally {
      env.NODE_ENV = originalNodeEnv;
    }
  });
});
