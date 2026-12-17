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
