import { act } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebMCPProvider } from "../src/react/WebMCPProvider.js";
import { useWebMCPContext } from "../src/react/context.js";

function SSRApp() {
  const { isSupported, runtime, activeTools } = useWebMCPContext();
  return (
    <main>
      <span data-testid="ssr-supported">{String(isSupported)}</span>
      <span data-testid="ssr-runtime">{runtime}</span>
      <span data-testid="ssr-count">{activeTools.length}</span>
    </main>
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  if (typeof document !== "undefined") {
    delete document.modelContext;
    document.body.innerHTML = "";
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
});
