import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  WebMCPConfirmHost,
  WebMCPProvider,
  useWebMCPContext,
  useWebMCPTool,
  type WebMCPModelContext,
} from "../src/index.js";

function SSRApp() {
  const { isSupported, runtime, activeTools } = useWebMCPContext();
  return (
    <main>
      <span data-testid="ssr-supported">{String(isSupported)}</span>
      <span data-testid="ssr-runtime">{runtime}</span>
      <span data-testid="ssr-count">{activeTools.length}</span>
      <span data-testid="ssr-tools">{activeTools.join(",")}</span>
    </main>
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  if (typeof document !== "undefined") {
    delete document.modelContext;
    document.body.innerHTML = "";
  }
  if (typeof window !== "undefined") {
    delete window.toolManager;
  }
  if (typeof navigator !== "undefined") {
    delete (navigator as { modelContext?: WebMCPModelContext }).modelContext;
  }
});

describe("SSR and hydration safety", () => {
  it("renders via react-dom/server renderToString with browser globals undefined and isSupported=false", () => {
    vi.stubGlobal("document", undefined);
    vi.stubGlobal("window", undefined);
    vi.stubGlobal("navigator", undefined);

    const html = renderToString(
      <WebMCPProvider>
        <SSRApp />
      </WebMCPProvider>
    );

    expect(html).toContain('data-testid="ssr-supported">false<');
    expect(html).toContain('data-testid="ssr-runtime">unsupported<');
    expect(html).toContain('data-testid="ssr-count">0<');
  });

  it("hydrates server-rendered HTML with zero React hydration warnings and flips isSupported after mount", async () => {
    const serverHtml = renderToString(
      <WebMCPProvider>
        <SSRApp />
      </WebMCPProvider>
    );

    expect(serverHtml).toContain('data-testid="ssr-supported">false<');

    // Simulate a WebMCP-enabled browser on the client
    document.modelContext = {
      registerTool: vi.fn(async () => undefined),
    };

    const container = document.createElement("div");
    container.innerHTML = serverHtml;
    document.body.appendChild(container);

    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    let root: ReturnType<typeof hydrateRoot> | undefined;
    await act(async () => {
      root = hydrateRoot(
        container,
        <WebMCPProvider>
          <SSRApp />
        </WebMCPProvider>
      );
    });

    // Zero React hydration mismatch warnings
    expect(consoleErrorSpy).not.toHaveBeenCalled();

    // Post-mount useEffect detects document.modelContext
    expect(
      container.querySelector('[data-testid="ssr-supported"]')?.textContent
    ).toBe("true");
    expect(
      container.querySelector('[data-testid="ssr-runtime"]')?.textContent
    ).toBe("document-model-context");

    await act(async () => {
      root?.unmount();
    });
  });

  it("maintains Provider-free SSR and hydrateRoot parity with zero hydration warnings", async () => {
    function StandaloneSSRTree() {
      const ctx = useWebMCPContext();
      const tool = useWebMCPTool({
        name: "ssr_standalone_tool",
        description: "Standalone SSR tool",
        execute: async () => ({ ok: true }),
      });
      return (
        <section>
          <span data-testid="pf-supported">{String(ctx.isSupported)}</span>
          <span data-testid="pf-runtime">{ctx.runtime}</span>
          <span data-testid="pf-tools">{ctx.activeTools.join(",")}</span>
          <span data-testid="pf-tool-reg">{String(tool.isRegistered)}</span>
        </section>
      );
    }

    // Server render with browser globals undefined
    const origDoc = globalThis.document;
    const origWin = globalThis.window;
    const origNav = globalThis.navigator;
    let serverHtml = "";
    try {
      vi.stubGlobal("document", undefined);
      vi.stubGlobal("window", undefined);
      vi.stubGlobal("navigator", undefined);
      serverHtml = renderToString(<StandaloneSSRTree />);
    } finally {
      vi.stubGlobal("document", origDoc);
      vi.stubGlobal("window", origWin);
      vi.stubGlobal("navigator", origNav);
    }

    expect(serverHtml).toContain('data-testid="pf-supported">false<');
    expect(serverHtml).toContain('data-testid="pf-runtime">unsupported<');
    expect(serverHtml).toContain('data-testid="pf-tools"><');
    expect(serverHtml).toContain('data-testid="pf-tool-reg">false<');

    // Hydrate in a WebMCP-enabled browser without <WebMCPProvider>
    document.modelContext = {
      registerTool: vi.fn(async () => undefined),
    };

    const container = document.createElement("div");
    container.innerHTML = serverHtml;
    document.body.appendChild(container);

    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    let root: ReturnType<typeof hydrateRoot> | undefined;
    await act(async () => {
      root = hydrateRoot(container, <StandaloneSSRTree />);
    });

    expect(consoleErrorSpy).not.toHaveBeenCalled();

    await waitFor(() => {
      expect(
        container.querySelector('[data-testid="pf-supported"]')?.textContent
      ).toBe("true");
      expect(
        container.querySelector('[data-testid="pf-runtime"]')?.textContent
      ).toBe("document-model-context");
      expect(
        container.querySelector('[data-testid="pf-tools"]')?.textContent
      ).toBe("ssr_standalone_tool");
      expect(
        container.querySelector('[data-testid="pf-tool-reg"]')?.textContent
      ).toBe("true");
    });

    await act(async () => {
      root?.unmount();
    });
  });

  it("renders <WebMCPConfirmHost /> safely during SSR and hydrates with zero hydration warnings", async () => {
    function ConfirmHostSSRApp() {
      return (
        <div>
          <span data-testid="host-ssr-marker">ready</span>
          <WebMCPConfirmHost
            renderConfirm={(props) => (
              <div data-testid="ssr-custom-confirm">{props.title}</div>
            )}
          />
        </div>
      );
    }

    const origDoc = globalThis.document;
    const origWin = globalThis.window;
    const origNav = globalThis.navigator;
    let serverHtml = "";
    try {
      vi.stubGlobal("document", undefined);
      vi.stubGlobal("window", undefined);
      vi.stubGlobal("navigator", undefined);
      serverHtml = renderToString(<ConfirmHostSSRApp />);
    } finally {
      vi.stubGlobal("document", origDoc);
      vi.stubGlobal("window", origWin);
      vi.stubGlobal("navigator", origNav);
    }

    expect(serverHtml).toContain('data-testid="host-ssr-marker">ready<');
    expect(serverHtml).not.toContain("ssr-custom-confirm");

    const container = document.createElement("div");
    container.innerHTML = serverHtml;
    document.body.appendChild(container);

    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    let root: ReturnType<typeof hydrateRoot> | undefined;
    await act(async () => {
      root = hydrateRoot(container, <ConfirmHostSSRApp />);
    });

    expect(consoleErrorSpy).not.toHaveBeenCalled();

    await act(async () => {
      root?.unmount();
    });
  });
});

describe("Standalone useWebMCPContext — runtime detection, legacy isolation, and activeTools sync", () => {
  it("detects document.modelContext after mount without <WebMCPProvider>", async () => {
    document.modelContext = {
      registerTool: vi.fn(async () => undefined),
    };

    render(<SSRApp />);
    await waitFor(() => {
      expect(screen.getByTestId("ssr-supported").textContent).toBe("true");
    });
    expect(screen.getByTestId("ssr-runtime").textContent).toBe(
      "document-model-context"
    );
  });

  it("detects window.toolManager after mount without <WebMCPProvider>", async () => {
    window.toolManager = {
      registerTool: vi.fn(async () => undefined),
    };

    render(<SSRApp />);
    await waitFor(() => {
      expect(screen.getByTestId("ssr-supported").textContent).toBe("true");
    });
    expect(screen.getByTestId("ssr-runtime").textContent).toBe(
      "window-tool-manager"
    );
  });

  it("ignores legacy navigator.modelContext in standalone mode and respects ancestor <WebMCPProvider allowLegacyNavigatorFallback={true}>", async () => {
    Object.defineProperty(navigator, "modelContext", {
      value: {
        registerTool: vi.fn(async () => undefined),
      } satisfies WebMCPModelContext,
      configurable: true,
      writable: true,
    });

    // Standalone ignores navigator.modelContext
    const standalone = render(<SSRApp />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByTestId("ssr-supported").textContent).toBe("false");
    expect(screen.getByTestId("ssr-runtime").textContent).toBe("unsupported");
    standalone.unmount();

    // Ancestor <WebMCPProvider allowLegacyNavigatorFallback={true}> takes precedence
    render(
      <WebMCPProvider allowLegacyNavigatorFallback={true}>
        <SSRApp />
      </WebMCPProvider>
    );
    await waitFor(() => {
      expect(screen.getByTestId("ssr-supported").textContent).toBe("true");
    });
    expect(screen.getByTestId("ssr-runtime").textContent).toBe(
      "legacy-navigator"
    );
  });

  it("synchronizes activeTools with standalone useWebMCPTool mount and unmount", async () => {
    document.modelContext = {
      registerTool: vi.fn(async () => undefined),
    };

    function ExportCsvTool() {
      useWebMCPTool({
        name: "export_csv",
        description: "Export rows as CSV",
        execute: async () => ({ ok: true }),
      });
      return null;
    }

    function Host({ showTool }: { showTool: boolean }) {
      return (
        <div>
          <SSRApp />
          {showTool ? <ExportCsvTool /> : null}
        </div>
      );
    }

    const { rerender } = render(<Host showTool={true} />);

    await waitFor(() => {
      expect(screen.getByTestId("ssr-tools").textContent).toBe("export_csv");
    });

    rerender(<Host showTool={false} />);
    await waitFor(() => {
      expect(screen.getByTestId("ssr-tools").textContent).toBe("");
    });
  });
});
