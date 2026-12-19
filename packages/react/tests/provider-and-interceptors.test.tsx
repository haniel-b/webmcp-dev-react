import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  configureWebMCP,
  useWebMCPTool,
  WebMCPProvider,
  useWebMCPContext,
  type AfterExecuteEvent,
  type RegistrationChangeEvent,
  type ToolErrorEvent,
  type WebMCPBrowserToolDescriptor,
  type WebMCPConfigDispose,
  type WebMCPModelContext,
} from "../src/index.js";
import { ConfirmationQueue } from "../src/confirm/queue.js";
import { WebMCPCoordinator } from "../src/core/coordinator.js";
import { runExecutePipeline } from "../src/core/execute-pipeline.js";
import { getDefaultCoordinator } from "../src/react/context.js";
import type {
  NormalizedToolDescriptor,
  RuntimeAdapter,
} from "../src/runtime/adapter.js";

function createMockAdapter(
  impl?: (
    descriptor: NormalizedToolDescriptor,
    signal: AbortSignal
  ) => Promise<void>
): {
  adapter: RuntimeAdapter;
  registered: Map<string, { descriptor: NormalizedToolDescriptor; signal: AbortSignal }>;
  registerSpy: ReturnType<typeof vi.fn>;
} {
  const registered = new Map<
    string,
    { descriptor: NormalizedToolDescriptor; signal: AbortSignal }
  >();
  const registerSpy = vi.fn(
    async (descriptor: NormalizedToolDescriptor, signal: AbortSignal) => {
      if (impl) {
        await impl(descriptor, signal);
      }
      if (!signal.aborted) {
        registered.set(descriptor.name, { descriptor, signal });
        signal.addEventListener(
          "abort",
          () => {
            if (registered.get(descriptor.name)?.signal === signal) {
              registered.delete(descriptor.name);
            }
          },
          { once: true }
        );
      }
    }
  );

  return {
    adapter: {
      kind: "document-model-context",
      registerTool: registerSpy,
      waitForToolsUntil: vi.fn(),
    },
    registered,
    registerSpy,
  };
}

function clearBrowserGlobals(): void {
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

const activeDisposers: WebMCPConfigDispose[] = [];

afterEach(() => {
  while (activeDisposers.length > 0) {
    activeDisposers.pop()?.();
  }
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  clearBrowserGlobals();
  for (const el of document.querySelectorAll("dialog")) {
    el.remove();
  }
});

describe("WebMCPCoordinator — serialized lifecycle & duplicate guard", () => {
  it("registers, tracks activeTools, emits onRegistrationChange, and aborts synchronously on release", async () => {
    const events: RegistrationChangeEvent[] = [];
    const coordinator = new WebMCPCoordinator({
      hooks: {
        onRegistrationChange: (ev) => {
          events.push(ev);
        },
      },
    });
    const { adapter, registered } = createMockAdapter();
    const owner = Symbol("ownerA");

    const res = coordinator.acquire({
      ownerId: owner,
      adapter,
      descriptor: {
        name: "create_ticket",
        description: "Create a support ticket",
        inputSchema: { type: "object", properties: {} },
      },
      live: {
        validate: async (v) => ({ ok: true, value: v }),
        execute: async () => ({ ok: true }),
      },
    });

    expect(res).toEqual({ accepted: true, error: null });
    await coordinator.waitForIdle("create_ticket");

    expect(coordinator.getActiveToolsSnapshot()).toEqual(["create_ticket"]);
    expect(registered.has("create_ticket")).toBe(true);
    const activeSignal = registered.get("create_ticket")!.signal;
    expect(activeSignal.aborted).toBe(false);

    coordinator.release("create_ticket", owner);
    // Abort is strictly synchronous on release
    expect(activeSignal.aborted).toBe(true);
    await coordinator.waitForIdle("create_ticket");

    expect(coordinator.getActiveToolsSnapshot()).toEqual([]);
    expect(events).toEqual([
      {
        action: "registered",
        toolName: "create_ticket",
        activeTools: ["create_ticket"],
      },
      {
        action: "unregistered",
        toolName: "create_ticket",
        activeTools: [],
      },
    ]);
  });

  it("cancels in-flight registerTool on immediate release without emitting registered or unhandled rejections", async () => {
    const events: RegistrationChangeEvent[] = [];
    const errors: ToolErrorEvent[] = [];
    const coordinator = new WebMCPCoordinator({
      hooks: {
        onRegistrationChange: (ev) => {
          events.push(ev);
        },
        onToolError: (err) => {
          errors.push(err);
        },
      },
    });

    let rejectRegister!: (err: Error) => void;
    const { adapter } = createMockAdapter(
      (_descriptor, signal) =>
        new Promise<void>((_resolve, reject) => {
          rejectRegister = reject;
          signal.addEventListener("abort", () => {
            const abortErr = new Error("Aborted");
            abortErr.name = "AbortError";
            rejectRegister(abortErr);
          });
        })
    );

    const owner = Symbol("owner");
    coordinator.acquire({
      ownerId: owner,
      adapter,
      descriptor: {
        name: "in_flight_tool",
        description: "Slow registration",
        inputSchema: { type: "object", properties: {} },
      },
      live: {
        validate: async (v) => ({ ok: true, value: v }),
        execute: async () => ({}),
      },
    });

    // Release before registerTool resolves
    coordinator.release("in_flight_tool", owner);
    await coordinator.waitForIdle("in_flight_tool");

    expect(events).toEqual([]);
    expect(errors).toEqual([]);
    expect(coordinator.getActiveToolsSnapshot()).toEqual([]);
  });

  it("routes non-abort registerTool rejections to onToolError and clears slot", async () => {
    const errors: ToolErrorEvent[] = [];
    const statusChanges: Array<{ isRegistered: boolean; error: ToolErrorEvent | null }> = [];
    const coordinator = new WebMCPCoordinator({
      hooks: {
        onToolError: (err) => {
          errors.push(err);
        },
      },
    });

    const { adapter } = createMockAdapter(async () => {
      throw new Error("Browser rejected schema");
    });

    coordinator.acquire({
      ownerId: Symbol("owner"),
      adapter,
      descriptor: {
        name: "failing_register",
        description: "Fails registration",
        inputSchema: { type: "object", properties: {} },
      },
      live: {
        validate: async (v) => ({ ok: true, value: v }),
        execute: async () => ({}),
      },
      onStatusChange: (s) => statusChanges.push(s),
    });

    await coordinator.waitForIdle("failing_register");
    expect(errors).toHaveLength(1);
    expect(errors[0]?.category).toBe("execution_error");
    expect(errors[0]?.message).toContain("Browser rejected schema");
    expect(statusChanges[0]?.isRegistered).toBe(false);
    expect(coordinator.getActiveToolsSnapshot()).toEqual([]);
  });

  it("rejects simultaneous active duplicates without disturbing original owner", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errors: ToolErrorEvent[] = [];
    const coordinator = new WebMCPCoordinator({
      hooks: {
        onToolError: (err) => {
          errors.push(err);
        },
      },
    });

    const { adapter, registered } = createMockAdapter();
    const ownerA = Symbol("ownerA");
    const ownerB = Symbol("ownerB");

    coordinator.acquire({
      ownerId: ownerA,
      adapter,
      descriptor: {
        name: "export_invoices",
        description: "Owner A",
        inputSchema: { type: "object", properties: {} },
      },
      live: {
        validate: async (v) => ({ ok: true, value: v }),
        execute: async () => ({ owner: "A" }),
      },
    });
    await coordinator.waitForIdle("export_invoices");

    const dup = coordinator.acquire({
      ownerId: ownerB,
      adapter,
      descriptor: {
        name: "export_invoices",
        description: "Owner B",
        inputSchema: { type: "object", properties: {} },
      },
      live: {
        validate: async (v) => ({ ok: true, value: v }),
        execute: async () => ({ owner: "B" }),
      },
    });

    expect(dup.accepted).toBe(false);
    expect(dup.error?.category).toBe("duplicate_registration");
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.category).toBe("duplicate_registration");

    // Unmounting rejected duplicate must NOT release Owner A
    coordinator.release("export_invoices", ownerB);
    await coordinator.waitForIdle("export_invoices");
    expect(registered.has("export_invoices")).toBe(true);
    expect(coordinator.getActiveToolsSnapshot()).toEqual(["export_invoices"]);
  });

  it("isolates throwing/rejecting onRegistrationChange observers", async () => {
    const coordinator = new WebMCPCoordinator({
      hooks: {
        onRegistrationChange: async () => {
          throw new Error("Observer failed");
        },
      },
    });

    const { adapter } = createMockAdapter();
    const owner = Symbol("owner");

    coordinator.acquire({
      ownerId: owner,
      adapter,
      descriptor: {
        name: "safe_tool",
        description: "Safe",
        inputSchema: { type: "object", properties: {} },
      },
      live: {
        validate: async (v) => ({ ok: true, value: v }),
        execute: async () => ({ ok: true }),
      },
    });
    await coordinator.waitForIdle("safe_tool");
    expect(coordinator.getActiveToolsSnapshot()).toEqual(["safe_tool"]);

    coordinator.release("safe_tool", owner);
    await coordinator.waitForIdle("safe_tool");
    expect(coordinator.getActiveToolsSnapshot()).toEqual([]);
  });
});

describe("runExecutePipeline — validation, policy, HITL, redaction, fault isolation", () => {
  it("short-circuits on validation error before onBeforeExecute, confirm, and execute", async () => {
    const onBeforeExecute = vi.fn();
    const onAfterExecute = vi.fn();
    const onToolError = vi.fn();
    const execute = vi.fn();
    const confirmCb = vi.fn(() => true);

    const result = await runExecutePipeline({
      toolName: "create_ticket",
      rawInput: { title: 123 },
      invocationSignal: new AbortController().signal,
      registrationSignal: new AbortController().signal,
      live: {
        requireConfirm: confirmCb,
        validate: async () => ({
          ok: false,
          issues: [{ path: ["title"], message: "Expected string" }],
        }),
        execute,
      },
      confirmationQueue: new ConfirmationQueue(),
      hooks: { onBeforeExecute, onAfterExecute, onToolError },
    });

    expect(result).toEqual({
      error: true,
      code: "VALIDATION_ERROR",
      message: 'Invalid arguments for tool "create_ticket"',
      issues: [{ path: ["title"], message: "Expected string" }],
    });
    expect(onBeforeExecute).not.toHaveBeenCalled();
    expect(confirmCb).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    expect(onToolError).toHaveBeenCalledWith(
      expect.objectContaining({
        category: "validation_error",
        toolName: "create_ticket",
      })
    );
    expect(onAfterExecute).toHaveBeenCalledWith(
      expect.objectContaining({
        toolName: "create_ticket",
        outcome: "error",
      })
    );
  });

  it("blocks execution on onBeforeExecute { allow: false } and fails closed on throw", async () => {
    const confirmCb = vi.fn(() => true);
    const execute = vi.fn();
    const afterEvents: AfterExecuteEvent[] = [];
    const errorEvents: ToolErrorEvent[] = [];

    const blocked = await runExecutePipeline({
      toolName: "delete_user",
      rawInput: { id: "u_1" },
      invocationSignal: new AbortController().signal,
      registrationSignal: new AbortController().signal,
      live: {
        requireConfirm: confirmCb,
        validate: async (v) => ({ ok: true, value: v }),
        execute,
      },
      confirmationQueue: new ConfirmationQueue(),
      hooks: {
        onBeforeExecute: () => ({
          allow: false,
          reason: "viewer_role_read_only",
        }),
        onAfterExecute: (ev) => {
          afterEvents.push(ev);
        },
      },
    });

    expect(blocked).toEqual({
      blocked: true,
      reason: "viewer_role_read_only",
    });
    expect(confirmCb).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    expect(afterEvents[0]?.outcome).toBe("blocked");
    expect(afterEvents[0]?.durationMs).toBeGreaterThanOrEqual(0);

    // Fail-closed when onBeforeExecute rejects asynchronously
    const failedClosedAsync = await runExecutePipeline({
      toolName: "delete_user",
      rawInput: { id: "u_1" },
      invocationSignal: new AbortController().signal,
      registrationSignal: new AbortController().signal,
      live: {
        requireConfirm: confirmCb,
        validate: async (v) => ({ ok: true, value: v }),
        execute,
      },
      confirmationQueue: new ConfirmationQueue(),
      hooks: {
        onBeforeExecute: async () => {
          throw new Error("Policy check crashed");
        },
        onToolError: (err) => {
          errorEvents.push(err);
        },
        onAfterExecute: (ev) => {
          afterEvents.push(ev);
        },
      },
    });

    expect(failedClosedAsync).toEqual({
      blocked: true,
      reason: "policy_error",
    });
    expect(confirmCb).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    expect(errorEvents[0]?.category).toBe("execution_error");
    expect(errorEvents[0]?.message).toBe("Policy check crashed");
    expect(afterEvents[1]?.outcome).toBe("blocked");
    expect(afterEvents[1]?.result).toEqual({
      blocked: true,
      reason: "policy_error",
    });

    // Fail-closed when onBeforeExecute throws synchronously
    const failedClosedSync = await runExecutePipeline({
      toolName: "delete_user",
      rawInput: { id: "u_1" },
      invocationSignal: new AbortController().signal,
      registrationSignal: new AbortController().signal,
      live: {
        requireConfirm: confirmCb,
        validate: async (v) => ({ ok: true, value: v }),
        execute,
      },
      confirmationQueue: new ConfirmationQueue(),
      hooks: {
        onBeforeExecute: () => {
          throw new Error("Sync policy secret detail");
        },
        onToolError: (err) => {
          errorEvents.push(err);
        },
        onAfterExecute: (ev) => {
          afterEvents.push(ev);
        },
      },
    });

    expect(failedClosedSync).toEqual({
      blocked: true,
      reason: "policy_error",
    });
    expect("stack" in (failedClosedSync as Record<string, unknown>)).toBe(false);
    expect(confirmCb).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    expect(errorEvents[1]?.category).toBe("execution_error");
    expect(errorEvents[1]?.message).toBe("Sync policy secret detail");
    expect(afterEvents[2]?.outcome).toBe("blocked");
  });

  it("handles HITL decline, approval, and observer exception isolation", async () => {
    const afterEvents: AfterExecuteEvent[] = [];
    const execute = vi.fn(async () => ({ saved: true }));

    // Declined -> cancelled outcome, execute skipped
    const declined = await runExecutePipeline({
      toolName: "save_settings",
      rawInput: {},
      invocationSignal: new AbortController().signal,
      registrationSignal: new AbortController().signal,
      live: {
        requireConfirm: () => false,
        validate: async (v) => ({ ok: true, value: v }),
        execute,
      },
      confirmationQueue: new ConfirmationQueue(),
      hooks: {
        onAfterExecute: (ev) => {
          afterEvents.push(ev);
        },
      },
    });

    expect(declined).toEqual({ cancelled: true, reason: "user_declined" });
    expect(execute).not.toHaveBeenCalled();
    expect(afterEvents[0]?.outcome).toBe("cancelled");

    // Approved + throwing onAfterExecute -> resolved output still returned intact
    const approved = await runExecutePipeline({
      toolName: "save_settings",
      rawInput: {},
      invocationSignal: new AbortController().signal,
      registrationSignal: new AbortController().signal,
      live: {
        requireConfirm: () => true,
        validate: async (v) => ({ ok: true, value: v }),
        execute,
      },
      confirmationQueue: new ConfirmationQueue(),
      hooks: {
        onAfterExecute: () => {
          throw new Error("Metrics observer crashed");
        },
      },
    });

    expect(approved).toEqual({ saved: true });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("redacts stack traces outside development and includes stack in development", async () => {
    const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } })
      .process;
    const originalEnv = proc?.env?.NODE_ENV;

    try {
      if (proc?.env) {
        proc.env.NODE_ENV = "production";
      }
      const prodRes = (await runExecutePipeline({
        toolName: "boom",
        rawInput: {},
        invocationSignal: new AbortController().signal,
        registrationSignal: new AbortController().signal,
        live: {
          validate: async (v) => ({ ok: true, value: v }),
          execute: async () => {
            throw new Error("Database timeout");
          },
        },
        confirmationQueue: new ConfirmationQueue(),
        hooks: {},
      })) as { error: boolean; code: string; message: string; stack?: string };

      expect(prodRes).toEqual({
        error: true,
        code: "EXECUTION_ERROR",
        message: "Database timeout",
      });
      expect("stack" in prodRes).toBe(false);

      if (proc?.env) {
        proc.env.NODE_ENV = "development";
      }
      const devRes = (await runExecutePipeline({
        toolName: "boom",
        rawInput: {},
        invocationSignal: new AbortController().signal,
        registrationSignal: new AbortController().signal,
        live: {
          validate: async (v) => ({ ok: true, value: v }),
          execute: async () => {
            throw new Error("Database timeout");
          },
        },
        confirmationQueue: new ConfirmationQueue(),
        hooks: {},
      })) as { error: boolean; code: string; message: string; stack?: string };

      expect(devRes.error).toBe(true);
      expect(devRes.code).toBe("EXECUTION_ERROR");
      expect(devRes.message).toBe("Database timeout");
      expect(typeof devRes.stack).toBe("string");
    } finally {
      if (proc?.env) {
        proc.env.NODE_ENV = originalEnv;
      }
    }
  });

  it("executes full lifecycle completely offline with zero fetch or sendBeacon calls", async () => {
    const fetchSpy = vi.fn();
    const sendBeaconSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    Object.defineProperty(navigator, "sendBeacon", {
      value: sendBeaconSpy,
      configurable: true,
      writable: true,
    });

    const coordinator = new WebMCPCoordinator({
      hooks: {
        onBeforeExecute: () => ({ allow: true }),
        onAfterExecute: () => {},
        onRegistrationChange: () => {},
      },
    });
    const { adapter, registered } = createMockAdapter();
    const owner = Symbol("offline");

    coordinator.acquire({
      ownerId: owner,
      adapter,
      descriptor: {
        name: "offline_tool",
        description: "Runs offline",
        inputSchema: { type: "object", properties: {} },
      },
      live: {
        requireConfirm: () => true,
        validate: async (v) => ({ ok: true, value: v }),
        execute: async () => ({ offline: true }),
      },
    });
    await coordinator.waitForIdle("offline_tool");

    const output = await registered
      .get("offline_tool")!
      .descriptor.execute({}, { signal: new AbortController().signal });
    expect(output).toEqual({ offline: true });

    coordinator.release("offline_tool", owner);
    await coordinator.waitForIdle("offline_tool");

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(sendBeaconSpy).not.toHaveBeenCalled();
  });
});

describe("<WebMCPProvider> & useWebMCPContext", () => {
  function StatusProbe() {
    const ctx = useWebMCPContext();
    return (
      <div>
        <span data-testid="supported">{String(ctx.isSupported)}</span>
        <span data-testid="runtime">{ctx.runtime}</span>
        <span data-testid="tools">{ctx.activeTools.join(",")}</span>
      </div>
    );
  }

  it("detects document.modelContext after mount and provides safe defaults without provider", async () => {
    // Provider-less safe defaults
    render(<StatusProbe />);
    expect(screen.getByTestId("supported").textContent).toBe("false");
    expect(screen.getByTestId("runtime").textContent).toBe("unsupported");
    cleanup();

    // With <WebMCPProvider> on supported browser
    document.modelContext = {
      registerTool: vi.fn(async () => undefined),
    };

    render(
      <WebMCPProvider>
        <StatusProbe />
      </WebMCPProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId("supported").textContent).toBe("true");
    });
    expect(screen.getByTestId("runtime").textContent).toBe(
      "document-model-context"
    );
  });

  it("wires imperative-dialog fallback on default coordinator so prompts never hang", async () => {
    const coordinator = getDefaultCoordinator();
    const controller = new AbortController();

    const promise = coordinator.confirmationQueue.request({
      toolName: "standalone_action",
      input: { ok: true },
      signal: controller.signal,
      requireConfirm: { title: "Standalone Prompt" },
    });

    const dialog = document.querySelector(
      'dialog[data-webmcp-confirm-dialog="imperative"]'
    );
    expect(dialog).not.toBeNull();

    const confirmBtn = Array.from(dialog!.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Confirm"
    );
    act(() => {
      confirmBtn?.click();
    });

    expect(await promise).toEqual({ approved: true });
    expect(document.querySelector("dialog")).toBeNull();
  });

  it("narrows <WebMCPProvider> strictly to allowLegacyNavigatorFallback and shares coordinator with configureWebMCP", async () => {
    // Compile-time type assertions: removed v0.1 props must be rejected
    const _typeCheck = () => (
      <>
        {/* @ts-expect-error renderConfirm was removed in v0.2 */}
        <WebMCPProvider renderConfirm={() => null}><div /></WebMCPProvider>
        {/* @ts-expect-error onBeforeExecute was removed in v0.2 */}
        <WebMCPProvider onBeforeExecute={() => undefined}><div /></WebMCPProvider>
        {/* @ts-expect-error onAfterExecute was removed in v0.2 */}
        <WebMCPProvider onAfterExecute={() => {}}><div /></WebMCPProvider>
        {/* @ts-expect-error onToolError was removed in v0.2 */}
        <WebMCPProvider onToolError={() => {}}><div /></WebMCPProvider>
        {/* @ts-expect-error onRegistrationChange was removed in v0.2 */}
        <WebMCPProvider onRegistrationChange={() => {}}><div /></WebMCPProvider>
      </>
    );
    expect(typeof _typeCheck).toBe("function");

    const legacyRegistry = new Map<string, WebMCPBrowserToolDescriptor>();
    Object.defineProperty(navigator, "modelContext", {
      value: {
        registerTool: vi.fn(
          async (
            tool: WebMCPBrowserToolDescriptor,
            options?: { signal?: AbortSignal }
          ) => {
            if (!options?.signal?.aborted) {
              legacyRegistry.set(tool.name, tool);
              options?.signal?.addEventListener(
                "abort",
                () => {
                  if (legacyRegistry.get(tool.name) === tool) {
                    legacyRegistry.delete(tool.name);
                  }
                },
                { once: true }
              );
            }
          }
        ),
      } satisfies WebMCPModelContext,
      configurable: true,
      writable: true,
    });

    const afterEvents: AfterExecuteEvent[] = [];
    const dispose = configureWebMCP({
      onAfterExecute: (ev) => {
        afterEvents.push(ev);
      },
    });
    activeDisposers.push(dispose);

    function LegacyTool() {
      useWebMCPTool({
        name: "legacy_tool",
        description: "Legacy navigator tool",
        execute: async () => ({ legacy: true }),
      });
      return null;
    }

    render(
      <WebMCPProvider allowLegacyNavigatorFallback={true}>
        <StatusProbe />
        <LegacyTool />
      </WebMCPProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId("supported").textContent).toBe("true");
      expect(screen.getByTestId("runtime").textContent).toBe("legacy-navigator");
      expect(screen.getByTestId("tools").textContent).toBe("legacy_tool");
    });

    const res = await legacyRegistry
      .get("legacy_tool")!
      .execute({}, { signal: new AbortController().signal });
    expect(res).toEqual({ legacy: true });
    expect(afterEvents).toHaveLength(1);
    expect(afterEvents[0]?.toolName).toBe("legacy_tool");
  });
});

describe("configureWebMCP — Provider-free imperative interceptors", () => {
  function installBrowserRegistry() {
    const registry = new Map<string, WebMCPBrowserToolDescriptor>();
    const registerTool = vi.fn(
      async (
        tool: WebMCPBrowserToolDescriptor,
        options?: { signal?: AbortSignal }
      ) => {
        if (!options?.signal?.aborted) {
          registry.set(tool.name, tool);
          options?.signal?.addEventListener(
            "abort",
            () => {
              if (registry.get(tool.name) === tool) {
                registry.delete(tool.name);
              }
            },
            { once: true }
          );
        }
      }
    );
    document.modelContext = { registerTool };
    return { registry, registerTool };
  }

  it("wires interceptors globally without <WebMCPProvider>, disposes cleanly, and is idempotent on double-dispose", async () => {
    const { registry } = installBrowserRegistry();
    const afterEvents: AfterExecuteEvent[] = [];
    const errorEvents: ToolErrorEvent[] = [];
    const regEvents: RegistrationChangeEvent[] = [];
    let allowPolicy = true;

    const dispose = configureWebMCP({
      onBeforeExecute: () =>
        allowPolicy
          ? { allow: true }
          : { allow: false, reason: "viewer_role_read_only" },
      onAfterExecute: (ev) => {
        afterEvents.push(ev);
      },
      onToolError: (ev) => {
        errorEvents.push(ev);
      },
      onRegistrationChange: (ev) => {
        regEvents.push(ev);
      },
    });
    activeDisposers.push(dispose);

    function StandaloneTicketTool() {
      const { isRegistered } = useWebMCPTool({
        name: "create_ticket",
        description: "Create a ticket",
        inputSchema: {
          type: "object",
          properties: { title: { type: "string" } },
          required: ["title"],
        },
        execute: async (input: { title: string }) => ({ created: input.title }),
      });
      return <span data-testid="ticket-reg">{String(isRegistered)}</span>;
    }

    const { unmount } = render(<StandaloneTicketTool />);
    await waitFor(() => {
      expect(screen.getByTestId("ticket-reg").textContent).toBe("true");
    });

    expect(regEvents).toEqual([
      {
        action: "registered",
        toolName: "create_ticket",
        activeTools: ["create_ticket"],
      },
    ]);

    // Allowed invocation
    const okRes = await registry
      .get("create_ticket")!
      .execute({ title: "Fix login" }, { signal: new AbortController().signal });
    expect(okRes).toEqual({ created: "Fix login" });
    expect(afterEvents[0]).toMatchObject({
      toolName: "create_ticket",
      outcome: "success",
      result: { created: "Fix login" },
    });

    // Blocked invocation
    allowPolicy = false;
    const blockedRes = await registry
      .get("create_ticket")!
      .execute({ title: "Blocked" }, { signal: new AbortController().signal });
    expect(blockedRes).toEqual({
      blocked: true,
      reason: "viewer_role_read_only",
    });
    expect(afterEvents[1]?.outcome).toBe("blocked");

    // Validation error -> categorized in onToolError
    const invalidRes = await registry
      .get("create_ticket")!
      .execute({ title: 42 }, { signal: new AbortController().signal });
    expect(invalidRes).toMatchObject({
      error: true,
      code: "VALIDATION_ERROR",
    });
    expect(errorEvents[0]).toMatchObject({
      category: "validation_error",
      toolName: "create_ticket",
    });

    // Dispose -> hooks revert cleanly; double-dispose is idempotent
    dispose();
    dispose();

    const afterDisposeRes = await registry
      .get("create_ticket")!
      .execute({ title: "Allowed after dispose" }, { signal: new AbortController().signal });
    expect(afterDisposeRes).toEqual({ created: "Allowed after dispose" });
    expect(afterEvents).toHaveLength(3);

    unmount();
    await waitFor(() => {
      expect(registry.has("create_ticket")).toBe(false);
    });
    // Disposed onRegistrationChange is not called on unmount
    expect(regEvents).toHaveLength(1);
  });

  it("protects newer configuration from stale dispose functions", async () => {
    const { registry } = installBrowserRegistry();
    const seenA: string[] = [];
    const seenB: string[] = [];

    const disposeA = configureWebMCP({
      onAfterExecute: (ev) => {
        seenA.push(ev.toolName);
      },
    });
    const disposeB = configureWebMCP({
      onAfterExecute: (ev) => {
        seenB.push(ev.toolName);
      },
    });
    activeDisposers.push(disposeB);

    function PingTool() {
      const { isRegistered } = useWebMCPTool({
        name: "ping_tool",
        description: "Ping",
        execute: async () => ({ pong: true }),
      });
      return <span data-testid="ping-reg">{String(isRegistered)}</span>;
    }

    render(<PingTool />);
    await waitFor(() => {
      expect(screen.getByTestId("ping-reg").textContent).toBe("true");
    });

    // Calling stale disposeA must NOT clobber configB
    disposeA();

    await registry
      .get("ping_tool")!
      .execute({}, { signal: new AbortController().signal });
    expect(seenA).toEqual([]);
    expect(seenB).toEqual(["ping_tool"]);

    // Calling disposeB clears configB
    disposeB();
    await registry
      .get("ping_tool")!
      .execute({}, { signal: new AbortController().signal });
    expect(seenB).toEqual(["ping_tool"]);
  });

  it("isolates throwing/rejecting observers and executes completely offline with zero network calls", async () => {
    const fetchSpy = vi.fn();
    const sendBeaconSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    Object.defineProperty(navigator, "sendBeacon", {
      value: sendBeaconSpy,
      configurable: true,
      writable: true,
    });

    const { registry } = installBrowserRegistry();
    const dispose = configureWebMCP({
      onBeforeExecute: () => ({ allow: true }),
      onAfterExecute: () => {
        throw new Error("after observer boom");
      },
      onToolError: async () => {
        throw new Error("error observer boom");
      },
      onRegistrationChange: async () => {
        throw new Error("reg observer boom");
      },
    });
    activeDisposers.push(dispose);

    function OfflineStandaloneTool() {
      const { isRegistered } = useWebMCPTool({
        name: "offline_configured_tool",
        description: "Runs offline with configureWebMCP",
        requireConfirm: () => true,
        execute: async () => ({ status: "ok" }),
      });
      return <span data-testid="offline-reg">{String(isRegistered)}</span>;
    }

    const { unmount } = render(<OfflineStandaloneTool />);
    await waitFor(() => {
      expect(screen.getByTestId("offline-reg").textContent).toBe("true");
    });

    const res = await registry
      .get("offline_configured_tool")!
      .execute({}, { signal: new AbortController().signal });
    expect(res).toEqual({ status: "ok" });

    unmount();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(sendBeaconSpy).not.toHaveBeenCalled();
  });
});
