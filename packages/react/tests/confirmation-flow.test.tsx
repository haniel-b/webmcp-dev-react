import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  WebMCPConfirmHost,
  useWebMCPTool,
  type WebMCPBrowserToolDescriptor,
} from "../src/index.js";
import { ConfirmHost } from "../src/confirm/ConfirmHost.js";
import { presentImperativeConfirmDialog } from "../src/confirm/imperative-dialog.js";
import {
  ConfirmationQueue,
  formatConfirmInputPreview,
} from "../src/confirm/queue.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete document.modelContext;
  for (const el of document.querySelectorAll("dialog")) {
    el.remove();
  }
});

describe("ConfirmationQueue — FIFO, AbortSignal, and timeoutMs", () => {
  it("serializes parallel confirmation requests in FIFO order", async () => {
    const queue = new ConfirmationQueue();
    render(<ConfirmHost queue={queue} />);

    const c1 = new AbortController();
    const c2 = new AbortController();

    let p1!: ReturnType<ConfirmationQueue["request"]>;
    let p2!: ReturnType<ConfirmationQueue["request"]>;

    act(() => {
      p1 = queue.request({
        toolName: "delete_item",
        input: { id: 1 },
        signal: c1.signal,
        requireConfirm: { title: "First Prompt" },
      });
      p2 = queue.request({
        toolName: "archive_item",
        input: { id: 2 },
        signal: c2.signal,
        requireConfirm: { title: "Second Prompt" },
      });
    });

    expect(screen.getByText("First Prompt")).toBeTruthy();
    expect(screen.queryByText("Second Prompt")).toBeNull();
    expect(queue.pendingCount).toBe(1);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    });
    expect(await p1).toEqual({ approved: true });

    expect(screen.getByText("Second Prompt")).toBeTruthy();
    expect(screen.queryByText("First Prompt")).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    });
    expect(await p2).toEqual({ approved: false, reason: "user_declined" });
    expect(document.querySelector("dialog")).toBeNull();
  });

  it("handles pre-aborted signals immediately without queuing or rendering", async () => {
    const queue = new ConfirmationQueue();
    render(<ConfirmHost queue={queue} />);

    const controller = new AbortController();
    controller.abort();

    const result = await queue.request({
      toolName: "danger_op",
      input: {},
      signal: controller.signal,
      requireConfirm: true,
    });

    expect(result).toEqual({ approved: false, reason: "aborted" });
    expect(document.querySelector("dialog")).toBeNull();
  });

  it("aborts a queued item without ever rendering it and aborts an active item immediately", async () => {
    const queue = new ConfirmationQueue();
    const renderedTools: string[] = [];
    render(
      <ConfirmHost
        queue={queue}
        renderConfirm={(props) => {
          renderedTools.push(props.toolName);
          return (
            <div data-testid="custom-modal">
              <span>{props.toolName}</span>
              <button type="button" onClick={props.onConfirm}>
                Approve
              </button>
            </div>
          );
        }}
      />
    );

    const c1 = new AbortController();
    const c2 = new AbortController();
    const c3 = new AbortController();

    let p1!: ReturnType<ConfirmationQueue["request"]>;
    let p2!: ReturnType<ConfirmationQueue["request"]>;
    let p3!: ReturnType<ConfirmationQueue["request"]>;

    act(() => {
      p1 = queue.request({
        toolName: "tool_1",
        input: {},
        signal: c1.signal,
        requireConfirm: true,
      });
      p2 = queue.request({
        toolName: "tool_2_queued",
        input: {},
        signal: c2.signal,
        requireConfirm: true,
      });
      p3 = queue.request({
        toolName: "tool_3",
        input: {},
        signal: c3.signal,
        requireConfirm: true,
      });
    });

    expect(screen.getByText("tool_1")).toBeTruthy();

    // Abort tool_2 while still pending -> never renders
    await act(async () => {
      c2.abort();
    });
    expect(await p2).toEqual({ approved: false, reason: "aborted" });

    // Abort active tool_1 -> closes immediately and advances directly to tool_3
    await act(async () => {
      c1.abort();
    });
    expect(await p1).toEqual({ approved: false, reason: "aborted" });
    expect(screen.getByText("tool_3")).toBeTruthy();
    expect(renderedTools).not.toContain("tool_2_queued");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    });
    expect(await p3).toEqual({ approved: true });
    expect(screen.queryByTestId("custom-modal")).toBeNull();
  });

  it("imposes zero default timeout and enforces active-only timeoutMs", async () => {
    vi.useFakeTimers();
    const queue = new ConfirmationQueue();
    render(<ConfirmHost queue={queue} />);

    const c1 = new AbortController();
    const c2 = new AbortController();

    let p1!: ReturnType<ConfirmationQueue["request"]>;
    let p2!: ReturnType<ConfirmationQueue["request"]>;

    act(() => {
      p1 = queue.request({
        toolName: "no_timeout_tool",
        input: {},
        signal: c1.signal,
        requireConfirm: { title: "No Timeout" },
      });
      p2 = queue.request({
        toolName: "timed_tool",
        input: {},
        signal: c2.signal,
        requireConfirm: { title: "Timed Prompt", timeoutMs: 5000 },
      });
    });

    // Advance 60s while p1 (no timeout) is active -> neither p1 nor queued p2 expires
    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.getByText("No Timeout")).toBeTruthy();

    // Resolve p1 -> p2 becomes active and its 5000ms timer starts NOW
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    });
    expect(await p1).toEqual({ approved: true });
    expect(screen.getByText("Timed Prompt")).toBeTruthy();

    // After 4999ms p2 is still open
    await act(async () => {
      vi.advanceTimersByTime(4999);
    });
    expect(screen.getByText("Timed Prompt")).toBeTruthy();

    // At 5000ms p2 expires cleanly
    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(await p2).toEqual({ approved: false, reason: "timeout" });
    expect(document.querySelector("dialog")).toBeNull();
  });
});

describe("ConfirmDialog & ConfirmHost — UI, keyboard, XSS safety, and precedence", () => {
  it("supports Escape key cancellation and renders safe text-only truncated preview", async () => {
    const queue = new ConfirmationQueue();
    render(<ConfirmHost queue={queue} />);

    const controller = new AbortController();
    const xssPayload = '<img src="x" onerror="alert(1)" /><script>evil()</script>';
    const longText = "A".repeat(2500);

    let promise!: ReturnType<ConfirmationQueue["request"]>;
    act(() => {
      promise = queue.request({
        toolName: "delete_workspace_member",
        input: { html: xssPayload, longText },
        signal: controller.signal,
        requireConfirm: true,
      });
    });

    const dialog = document.querySelector("dialog");
    expect(dialog).not.toBeNull();
    expect(dialog?.getAttribute("aria-modal")).toBe("true");
    expect(dialog?.getAttribute("aria-labelledby")).toBeTruthy();
    expect(dialog?.getAttribute("aria-describedby")).toBeTruthy();

    // Zero injected HTML/script nodes
    expect(dialog?.querySelector("img")).toBeNull();
    expect(dialog?.querySelector("script")).toBeNull();

    const previewEl = dialog?.querySelector("[data-webmcp-confirm-preview]");
    expect(previewEl?.textContent).toContain("<img");
    expect(previewEl?.textContent).toContain("(truncated)");

    // Press Escape -> resolves user_declined
    await act(async () => {
      fireEvent.keyDown(document, { key: "Escape" });
    });

    expect(await promise).toEqual({ approved: false, reason: "user_declined" });
    expect(document.querySelector("dialog")).toBeNull();
  });

  it("handles circular input safely in formatConfirmInputPreview", () => {
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    expect(formatConfirmInputPreview(cyclic)).toContain("[Circular]");
  });

  it("enforces override precedence: per-tool onConfirm > per-tool render > provider renderConfirm > built-in dialog", async () => {
    const queue = new ConfirmationQueue();
    const providerRender = vi.fn((props) => (
      <div data-testid="provider-modal">
        <button type="button" onClick={props.onConfirm}>
          Provider OK
        </button>
      </div>
    ));

    render(<ConfirmHost queue={queue} renderConfirm={providerRender} />);

    // 1. Per-tool onConfirm callback beats both per-tool render and provider renderConfirm
    const perToolRender = vi.fn(() => <div data-testid="tool-modal" />);
    const perToolCallback = vi.fn(async () => true);

    const res1 = await queue.request({
      toolName: "cb_tool",
      input: { x: 1 },
      signal: new AbortController().signal,
      requireConfirm: {
        onConfirm: perToolCallback,
        render: perToolRender,
      },
    });
    expect(res1).toEqual({ approved: true });
    expect(perToolCallback).toHaveBeenCalledTimes(1);
    expect(perToolRender).not.toHaveBeenCalled();
    expect(providerRender).not.toHaveBeenCalled();

    // Function passed directly as requireConfirm also takes Precedence 1
    const directFn = vi.fn(() => false);
    const resDirect = await queue.request({
      toolName: "direct_fn_tool",
      input: {},
      signal: new AbortController().signal,
      requireConfirm: directFn,
    });
    expect(resDirect).toEqual({ approved: false, reason: "user_declined" });
    expect(directFn).toHaveBeenCalledTimes(1);
    expect(providerRender).not.toHaveBeenCalled();

    // 2. Per-tool render beats provider renderConfirm
    let p2!: ReturnType<ConfirmationQueue["request"]>;
    act(() => {
      p2 = queue.request({
        toolName: "custom_render_tool",
        input: {},
        signal: new AbortController().signal,
        requireConfirm: {
          render: (props) => (
            <div data-testid="per-tool-modal">
              <button type="button" onClick={props.onConfirm}>
                Tool OK
              </button>
            </div>
          ),
        },
      });
    });
    expect(screen.getByTestId("per-tool-modal")).toBeTruthy();
    expect(providerRender).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Tool OK" }));
    });
    expect(await p2).toEqual({ approved: true });

    // 3. Provider renderConfirm beats built-in <ConfirmDialog />
    let p3!: ReturnType<ConfirmationQueue["request"]>;
    act(() => {
      p3 = queue.request({
        toolName: "provider_modal_tool",
        input: {},
        signal: new AbortController().signal,
        requireConfirm: true,
      });
    });
    expect(screen.getByTestId("provider-modal")).toBeTruthy();
    expect(document.querySelector("dialog")).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Provider OK" }));
    });
    expect(await p3).toEqual({ approved: true });
  });

  it("fails closed when per-tool onConfirm throws or rejects and notifies onError", async () => {
    const queue = new ConfirmationQueue();
    const boom = new Error("Policy service unavailable");
    const onError = vi.fn();

    const result = await queue.request({
      toolName: "failing_cb_tool",
      input: {},
      signal: new AbortController().signal,
      requireConfirm: async () => {
        throw boom;
      },
      onError,
    });

    expect(onError).toHaveBeenCalledWith(boom);
    expect(result).toEqual({
      approved: false,
      reason: "user_declined",
      error: boom,
    });
  });
});

describe("presentImperativeConfirmDialog — standalone DOM fallback", () => {
  it("mounts a native <dialog> on document.body, escapes HTML, and cleans up on approve/cancel/abort", async () => {
    const queue = new ConfirmationQueue({
      fallbackPresenter: presentImperativeConfirmDialog,
    });

    // Approve flow
    const c1 = new AbortController();
    const p1 = queue.request({
      toolName: "standalone_tool",
      input: { markup: "<b>bold</b>" },
      signal: c1.signal,
      requireConfirm: { title: "Standalone Confirm" },
    });

    const dialog1 = document.querySelector(
      'dialog[data-webmcp-confirm-dialog="imperative"]'
    );
    expect(dialog1).not.toBeNull();
    expect(dialog1?.querySelector("b")).toBeNull();
    expect(dialog1?.textContent).toContain("<b>bold</b>");

    const confirmBtn = Array.from(dialog1!.querySelectorAll("button")).find(
      (b) => b.textContent === "Confirm"
    );
    confirmBtn?.click();
    expect(await p1).toEqual({ approved: true });
    expect(document.querySelector("dialog")).toBeNull();

    // Abort flow cleans up dialog immediately
    const c2 = new AbortController();
    const p2 = queue.request({
      toolName: "standalone_abort",
      input: {},
      signal: c2.signal,
      requireConfirm: true,
    });
    expect(document.querySelector("dialog")).not.toBeNull();

    c2.abort();
    expect(await p2).toEqual({ approved: false, reason: "aborted" });
    expect(document.querySelector("dialog")).toBeNull();
  });

  it("cancels safely if document is unavailable (SSR guard)", () => {
    vi.stubGlobal("document", undefined);
    const cancel = vi.fn();
    const teardown = presentImperativeConfirmDialog({
      id: 1,
      toolName: "ssr_tool",
      title: "Confirm",
      description: "Desc",
      input: {},
      confirmLabel: "Confirm",
      cancelLabel: "Cancel",
      signal: new AbortController().signal,
      approve: vi.fn(),
      cancel,
    });

    expect(cancel).toHaveBeenCalledTimes(1);
    teardown();
  });
});

function installMockBrowserRegistry() {
  const registry = new Map<string, WebMCPBrowserToolDescriptor>();
  document.modelContext = {
    registerTool: vi.fn(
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
    ),
  };
  return registry;
}

function getNodeEnvHolder(): { NODE_ENV?: string } {
  const proc = (globalThis as { process?: { env?: { NODE_ENV?: string } } })
    .process;
  if (!proc?.env) {
    throw new Error("Expected process.env in Vitest runtime");
  }
  return proc.env;
}

describe("<WebMCPConfirmHost /> — Provider-free custom confirmation host, precedence, and handoff", () => {
  it("supports zero-wrapper native <dialog> confirm/decline and zero-wrapper per-tool async onConfirm", async () => {
    const registry = installMockBrowserRegistry();
    const onConfirmSpy = vi.fn(async () => true);

    function Tools() {
      useWebMCPTool({
        name: "zero_wrapper_dialog",
        description: "Uses native dialog without wrappers",
        requireConfirm: { title: "Zero Wrapper Confirm" },
        execute: async () => ({ ok: "dialog" }),
      });
      useWebMCPTool({
        name: "zero_wrapper_callback",
        description: "Uses async onConfirm without wrappers",
        requireConfirm: { onConfirm: onConfirmSpy },
        execute: async () => ({ ok: "callback" }),
      });
      return null;
    }

    render(<Tools />);
    await waitFor(() => {
      expect(registry.has("zero_wrapper_dialog")).toBe(true);
      expect(registry.has("zero_wrapper_callback")).toBe(true);
    });

    // Zero-wrapper native <dialog> decline
    const declinePromise = registry
      .get("zero_wrapper_dialog")!
      .execute({}, { signal: new AbortController().signal });
    await waitFor(() => {
      expect(
        document.querySelector('dialog[data-webmcp-confirm-dialog="imperative"]')
      ).not.toBeNull();
    });
    const cancelBtn = Array.from(
      document.querySelectorAll<HTMLButtonElement>("dialog button")
    ).find((b) => b.textContent === "Cancel");
    act(() => {
      cancelBtn?.click();
    });
    expect(await declinePromise).toEqual({
      cancelled: true,
      reason: "user_declined",
    });

    // Zero-wrapper per-tool async onConfirm
    const cbRes = await registry
      .get("zero_wrapper_callback")!
      .execute({}, { signal: new AbortController().signal });
    expect(onConfirmSpy).toHaveBeenCalledTimes(1);
    expect(cbRes).toEqual({ ok: "callback" });
  });

  it("enforces full precedence with standalone <WebMCPConfirmHost /> and zero <WebMCPProvider>", async () => {
    const registry = installMockBrowserRegistry();
    const hostRender = vi.fn((props) => (
      <div data-testid="host-custom-modal">
        <span>{props.toolName}</span>
        <button type="button" onClick={props.onConfirm}>
          Host Confirm
        </button>
      </div>
    ));
    const perToolCallback = vi.fn(async () => true);

    function PrecedenceApp() {
      useWebMCPTool({
        name: "prec_callback",
        description: "Callback beats render & host",
        requireConfirm: {
          onConfirm: perToolCallback,
          render: () => <div data-testid="should-not-render" />,
        },
        execute: async () => ({ via: "onConfirm" }),
      });
      useWebMCPTool({
        name: "prec_tool_render",
        description: "Per-tool render beats host renderConfirm",
        requireConfirm: {
          render: (props) => (
            <div data-testid="tool-custom-modal">
              <button type="button" onClick={props.onConfirm}>
                Tool Confirm
              </button>
            </div>
          ),
        },
        execute: async () => ({ via: "toolRender" }),
      });
      useWebMCPTool({
        name: "prec_host_render",
        description: "Host renderConfirm beats built-in dialog",
        requireConfirm: true,
        execute: async () => ({ via: "hostRender" }),
      });
      return <WebMCPConfirmHost renderConfirm={hostRender} />;
    }

    render(<PrecedenceApp />);
    await waitFor(() => {
      expect(registry.has("prec_host_render")).toBe(true);
    });

    // 1. Per-tool onConfirm
    expect(
      await registry
        .get("prec_callback")!
        .execute({}, { signal: new AbortController().signal })
    ).toEqual({ via: "onConfirm" });
    expect(perToolCallback).toHaveBeenCalledTimes(1);
    expect(hostRender).not.toHaveBeenCalled();

    // 2. Per-tool render
    const p2 = registry
      .get("prec_tool_render")!
      .execute({}, { signal: new AbortController().signal });
    await waitFor(() => {
      expect(screen.getByTestId("tool-custom-modal")).toBeTruthy();
    });
    expect(hostRender).not.toHaveBeenCalled();
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Tool Confirm" }));
    });
    expect(await p2).toEqual({ via: "toolRender" });

    // 3. <WebMCPConfirmHost renderConfirm>
    const p3 = registry
      .get("prec_host_render")!
      .execute({}, { signal: new AbortController().signal });
    await waitFor(() => {
      expect(screen.getByTestId("host-custom-modal")).toBeTruthy();
    });
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Host Confirm" }));
    });
    expect(await p3).toEqual({ via: "hostRender" });
  });

  it("falls back safely to native <dialog> with dev-only warning when requireConfirm.render has no mounted <WebMCPConfirmHost />", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const env = getNodeEnvHolder();
    const originalEnv = env.NODE_ENV;
    const registry = installMockBrowserRegistry();

    try {
      function UnhostedRenderTool() {
        useWebMCPTool({
          name: "unhosted_render_tool",
          description: "Has custom render without host",
          requireConfirm: {
            title: "Unhosted Fallback",
            render: () => <div data-testid="never-mounted" />,
          },
          execute: async () => ({ executed: true }),
        });
        return null;
      }

      env.NODE_ENV = "development";
      render(<UnhostedRenderTool />);
      await waitFor(() => {
        expect(registry.has("unhosted_render_tool")).toBe(true);
      });

      const p = registry
        .get("unhosted_render_tool")!
        .execute({}, { signal: new AbortController().signal });

      await waitFor(() => {
        expect(
          document.querySelector('dialog[data-webmcp-confirm-dialog="imperative"]')
        ).not.toBeNull();
      });
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0]?.[0]).toContain("<WebMCPConfirmHost />");

      const confirmBtn = Array.from(
        document.querySelectorAll<HTMLButtonElement>("dialog button")
      ).find((b) => b.textContent === "Confirm");
      act(() => {
        confirmBtn?.click();
      });
      expect(await p).toEqual({ executed: true });
    } finally {
      env.NODE_ENV = originalEnv;
    }
  });

  it("warns in dev when multiple <WebMCPConfirmHost /> mount, promotes secondary host on unmount, and hands off to native <dialog> when last host unmounts", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const env = getNodeEnvHolder();
    const originalEnv = env.NODE_ENV;

    try {
      env.NODE_ENV = "development";
      const queue = new ConfirmationQueue({
        fallbackPresenter: presentImperativeConfirmDialog,
      });

      function DualHost({
        showFirst,
        showSecond,
      }: {
        showFirst: boolean;
        showSecond: boolean;
      }) {
        return (
          <div>
            {showFirst ? (
              <ConfirmHost
                queue={queue}
                renderConfirm={(props) => (
                  <div data-testid="host-1">
                    <button type="button" onClick={props.onConfirm}>
                      Confirm 1
                    </button>
                  </div>
                )}
              />
            ) : null}
            {showSecond ? (
              <ConfirmHost
                queue={queue}
                renderConfirm={(props) => (
                  <div data-testid="host-2">
                    <button type="button" onClick={props.onConfirm}>
                      Confirm 2
                    </button>
                  </div>
                )}
              />
            ) : null}
          </div>
        );
      }

      const { rerender } = render(
        <DualHost showFirst={true} showSecond={true} />
      );
      expect(warnSpy).toHaveBeenCalledTimes(1);

      let promptPromise!: ReturnType<ConfirmationQueue["request"]>;
      act(() => {
        promptPromise = queue.request({
          toolName: "handoff_tool",
          input: {},
          signal: new AbortController().signal,
          requireConfirm: { title: "Handoff Prompt" },
        });
      });

      // Only primary host-1 renders (zero duplicate modals)
      expect(screen.getByTestId("host-1")).toBeTruthy();
      expect(screen.queryByTestId("host-2")).toBeNull();

      // Unmount primary host-1 mid-prompt -> secondary host-2 is promoted
      rerender(<DualHost showFirst={false} showSecond={true} />);
      expect(screen.queryByTestId("host-1")).toBeNull();
      expect(screen.getByTestId("host-2")).toBeTruthy();

      // Unmount last host-2 mid-prompt -> hands off seamlessly to imperative native <dialog>
      rerender(<DualHost showFirst={false} showSecond={false} />);
      expect(screen.queryByTestId("host-2")).toBeNull();
      const impDialog = document.querySelector(
        'dialog[data-webmcp-confirm-dialog="imperative"]'
      );
      expect(impDialog).not.toBeNull();

      // Mount a fresh host while imperative <dialog> is open -> takes over without duplicates
      rerender(<DualHost showFirst={true} showSecond={false} />);
      expect(
        document.querySelector('dialog[data-webmcp-confirm-dialog="imperative"]')
      ).toBeNull();
      expect(screen.getByTestId("host-1")).toBeTruthy();

      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Confirm 1" }));
      });
      expect(await promptPromise).toEqual({ approved: true });
    } finally {
      env.NODE_ENV = originalEnv;
    }
  });
});
