# `@webmcp-dev/react`

[![npm version](https://img.shields.io/npm/v/%40webmcp-dev%2Freact)](https://www.npmjs.com/package/@webmcp-dev/react)
[![bundle size](https://img.shields.io/badge/gzip-%3C%2012%20KiB-brightgreen)](https://www.npmjs.com/package/@webmcp-dev/react)
[![license](https://img.shields.io/npm/l/%40webmcp-dev%2Freact)](https://github.com/haniel-b/webmcp-dev-react/blob/main/LICENSE)

React 18/19 and Next.js SDK for [W3C WebMCP](https://webmachinelearning.github.io/webmcp/) browser tools. Register typed tools directly from components with your existing Zod, Standard Schema, or JSON Schema definitions, require human approval on destructive actions, and ship zero runtime dependencies (`~10.7 KiB` gzipped, no root `<Provider>`).

```bash
pnpm add @webmcp-dev/react
# Optional: bring your existing Zod v3.24+ or Zod v4
pnpm add zod
```

Peer dependencies: `react` (`^18.2.0 || ^19.0.0`, required) and `zod` (`^3.24.0 || ^4.0.0`, optional).

## Quick Start

No `<WebMCPProvider>` is needed for modern WebMCP (`document.modelContext` and `window.toolManager`). Call `useWebMCPTool` and `useWebMCPContext` directly inside any client component:

```tsx
"use client";

import { useState } from "react";
import { z } from "zod";
import { useWebMCPContext, useWebMCPTool } from "@webmcp-dev/react";

const exportInvoicesSchema = z.object({
  format: z.enum(["csv", "json"]).describe("Export file format"),
  includeArchived: z.boolean().default(false).describe("Include archived rows"),
});

export function InvoicesToolbar() {
  const { isSupported, runtime, activeTools } = useWebMCPContext();
  const [lastFormat, setLastFormat] = useState<string | null>(null);

  const { isRegistered } = useWebMCPTool({
    name: "export_invoices",
    title: "Export Invoices",
    description: "Export visible workspace invoices",
    inputSchema: exportInvoicesSchema,
    annotations: { readOnlyHint: true },
    execute: async (input) => {
      setLastFormat(input.format);
      return { exportedCount: 42, format: input.format };
    },
  });

  useWebMCPTool({
    name: "delete_invoice",
    description: "Permanently delete an invoice after user confirmation",
    requireConfirm: {
      title: "Delete invoice?",
      description: "This action cannot be undone.",
    },
    execute: async () => ({ deleted: true }),
  });

  return (
    <div>
      {isSupported ? runtime : "unsupported"} | registered:{" "}
      {String(isRegistered)} | active: {activeTools.length} | last:{" "}
      {lastFormat ?? "none"}
    </div>
  );
}
```

## Why `@webmcp-dev/react`?

There are three common ways teams wire WebMCP in React today: calling `document.modelContext` directly, using a thin single-hook wrapper, or pulling in a full MCP/polyfill toolkit. `@webmcp-dev/react` aims for the footprint of a thin hook while solving the parts that actually break in real React apps:

| Capability | Raw WebMCP API | Minimal React hook | Heavy MCP / polyfill SDK | `@webmcp-dev/react` |
| :--- | :--- | :--- | :--- | :--- |
| Bundle & runtime deps | `0 B` (manual glue) | Small, `0` deps | Large (`ajv`, converters, polyfills, MCP transport) | `~10.7 KiB` gzip (`< 12 KiB` cap), `0` runtime deps |
| Root `<Provider>` required | No | Usually no | Often required | No (legacy `navigator.modelContext` only) |
| Schema & input validation | Hand-written JSON Schema, no validation | Plain JSON Schema only (or single validator) | Via heavy external validator deps | Zod v3.24+, Zod v4, Standard Schema v1, or raw JSON Schema + built-in validation |
| Human confirmation (HITL) | None (build modal, queue & abort logic yourself) | None | Rarely built in | Built-in `requireConfirm` (native `<dialog>`, FIFO queue, `AbortSignal`, or custom JSX) |
| Async readiness (`waitForToolsUntil`) | Manual promise wiring | Usually absent | Varies | Automatic on registration + independent `pending` prop |
| Strict Mode, SSR & stale closures | Manual `AbortController`, refs & SSR guards | Basic mount/unmount | Varies; some poll with `setInterval` | Serialized `AbortSignal` queue, live closure ref, `"use client"`, zero SSR reads, zero polling |
| Browser API evolution | Coupled to one global shape | Usually `document.modelContext` only | Often tied to legacy APIs or MCP envelopes | `document.modelContext` + W3C `window.toolManager`, plain JSON returns |
| Policy gates & observability | Roll your own wrapper | None | Often bundled with vendor telemetry | `configureWebMCP` (fail-closed policy + PostHog/Sentry/OTel hooks, `0` network calls) |

Four practical details behind those cells:

1. **Live React state without re-registering:** Updating `execute` never tears down and re-registers your browser tool. The latest handler runs via ref while `AbortController.abort()` cleans up reliably across Strict Mode double-mounts, in-flight unmounts, and route transitions (no router package imports needed).
2. **Real validation and redacted errors at the boundary:** Agent payloads are validated before confirmation or `execute()` runs. Invalid inputs return structured `{ error: true, code: "VALIDATION_ERROR", issues }`, and thrown errors strip stack traces outside `NODE_ENV === "development"`.
3. **Human approval that works today:** Neither Chrome 159 nor the current W3C WebMCP draft ships a native `requestUserInteraction` prompt. `requireConfirm` fills that gap with an accessible native `<dialog>` and FIFO queue, zero wrappers required.
4. **Enforced bundle guardrails:** Automated tests fail the build if minified gzipped ESM exceeds `12 KiB`, if `"use client";` leaves line 1, or if `fetch`, `XMLHttpRequest`, `sendBeacon`, `WebSocket`, `EventSource`, `eval`, `new Function`, `innerHTML`, `setInterval`, or removed WebMCP APIs appear in the output.

## Schemas

Pass any of the following to `inputSchema` (and optional `outputSchema`):

- **Omitted:** defaults to `{ type: "object", properties: {} }`.
- **Standard Schema v1 (`~standard.jsonSchema`):** Zod v4.2+ and compatible Standard Schema v1 libraries (such as Valibot or ArkType) convert via `{ target: "draft-2020-12" }` and run their own validator.
- **Zod v4.0 to v4.1 and Zod v3.24+:** built-in zero-dependency AST converters (no `zod-to-json-schema` needed).
- **Raw JSON Schema Draft 2020-12:** pass a plain JSON-serializable object when you do not use `zod`.

```tsx
"use client";

import { useWebMCPTool, type JsonSchemaObject } from "@webmcp-dev/react";

const filterSchema: JsonSchemaObject = {
  type: "object",
  required: ["query"],
  additionalProperties: false,
  properties: {
    query: { type: "string", minLength: 1, maxLength: 100 },
    limit: { type: "integer", minimum: 1, maximum: 50 },
  },
};

export function SearchBar() {
  useWebMCPTool<{ query: string; limit?: number }>({
    name: "search_records",
    description: "Filter table records by query",
    inputSchema: filterSchema,
    execute: async ({ query, limit = 20 }) => ({ query, limit }),
  });

  return null;
}
```

> **Raw JSON Schema validator scope:** To stay zero-dependency and CSP-safe (no `eval`, no `new Function`, no network `$ref` fetches), the built-in validator enforces the core Draft 2020-12 keyword set: `type`, `properties`, `required`, `additionalProperties`, `items`, `prefixItems`, `enum`, `const`, `minLength`, `maxLength`, `pattern`, `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `minItems`, `maxItems`, `allOf`, `anyOf`, `oneOf`, and `not`. It does not evaluate `$ref`, `patternProperties`, `uniqueItems`, or `format`. Use Zod or a Standard Schema v1 library when you need those.

## Human Confirmation (`requireConfirm` & `<WebMCPConfirmHost />`)

Setting `requireConfirm` pauses execution until the user approves, queues concurrent prompts FIFO, honors `AbortSignal` cancellation and optional `timeoutMs`, and sets `annotations.consequentialHint = true` by default (unless you explicitly set `consequentialHint: false`).

- **Zero wrapper:** `requireConfirm: true`, an options object, or a custom async `onConfirm` callback works directly with no root component.
- **Custom React UI:** mount `<WebMCPConfirmHost renderConfirm={...} />` once near your app root to render confirmation prompts with your own modal component (or use per-tool `requireConfirm.render`).

Override order:
1. Per-tool `onConfirm` callback (or passing a function directly as `requireConfirm`)
2. Per-tool `requireConfirm.render` (rendered inside `<WebMCPConfirmHost />`)
3. `<WebMCPConfirmHost renderConfirm={...} />`
4. Built-in accessible native `<dialog>`

```tsx
"use client";

import type { ReactNode } from "react";
import { WebMCPConfirmHost, useWebMCPTool } from "@webmcp-dev/react";

export function DeleteMemberButton({ memberId }: { memberId: string }) {
  useWebMCPTool({
    name: "delete_workspace_member",
    description: "Permanently remove a member from the workspace",
    requireConfirm: {
      title: "Remove workspace member?",
      description: `This removes member ${memberId}.`,
      confirmLabel: "Remove",
      cancelLabel: "Keep member",
      timeoutMs: 30_000,
    },
    execute: async () => ({ removed: memberId }),
  });

  return null;
}

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <WebMCPConfirmHost
        renderConfirm={({ title, description, onConfirm, onCancel }) => (
          <div role="dialog" aria-modal="true">
            <h3>{title}</h3>
            <p>{description}</p>
            <button type="button" onClick={onCancel}>
              Cancel
            </button>
            <button type="button" onClick={onConfirm}>
              Confirm
            </button>
          </div>
        )}
      />
    </>
  );
}
```

If multiple `<WebMCPConfirmHost />` instances mount at once, only the first mounted host renders prompts (with a dev warning). If `requireConfirm.render` is used without a mounted host, or if the last host unmounts mid-prompt, the SDK falls back to the built-in native `<dialog>` so confirmation is never bypassed or left hanging.

## Async Tool Readiness (`pending` & `waitForToolsUntil`)

When a page loads async permissions or account data, a browser agent inspecting tools immediately can miss actions that are not ready yet. With zero `<WebMCPProvider>` required, `@webmcp-dev/react` signals readiness to the browser's `waitForToolsUntil(promise)` API in two ways:

1. **In-flight registration:** Whenever an enabled `useWebMCPTool` starts `registerTool()`, the SDK hands a settlement promise to `waitForToolsUntil` without delaying registration and resolves it when registration settles, rejects, or aborts.
2. **Independent `pending?: boolean` (default `false`):** `pending` and `enabled` are completely separate controls:
   - `enabled` alone decides whether the tool calls `registerTool()`.
   - `pending: true` keeps one readiness promise open across re-renders whether `enabled` is `false` or `true`, resolving when `pending` turns `false` or the component unmounts.
   - Switching in one render from `{ pending: true, enabled: false }` to `{ pending: false, enabled: true }` starts the new `registerTool()` readiness promise before resolving the `pending` promise, leaving no gap.

```tsx
"use client";

import { useWebMCPTool } from "@webmcp-dev/react";

export function RefundAction({
  isLoadingPermissions,
  canRefund,
  orderId,
}: {
  isLoadingPermissions: boolean;
  canRefund: boolean;
  orderId: string;
}) {
  useWebMCPTool({
    name: "refund_order",
    description: "Issue a refund for the active order",
    pending: isLoadingPermissions,
    enabled: !isLoadingPermissions && canRefund,
    requireConfirm: true,
    execute: async () => ({ refundedOrderId: orderId }),
  });

  return null;
}
```

`waitForToolsUntil` is strictly advisory: on browsers that do not implement it (Safari, Firefox, older Chromium), it is a silent no-op. If a browser's `waitForToolsUntil` throws or rejects, `registerTool()` still runs immediately, `onToolError` is not called, and a `console.warn` is emitted only outside production (`process.env.NODE_ENV !== "production"`).

## Policy Gates & Observability (`configureWebMCP`)

Wire role checks and your existing analytics or error tracker (PostHog, Sentry, Datadog, OpenTelemetry) with `configureWebMCP(...)` at app startup or in a `useEffect`. No `<WebMCPProvider>` is needed, and the SDK itself makes zero network requests:

```tsx
"use client";

import { useEffect } from "react";
import { configureWebMCP } from "@webmcp-dev/react";

interface TelemetrySink {
  track: (event: string, props: Record<string, unknown>) => void;
  captureError: (message: string, context: Record<string, unknown>) => void;
}

export function useWebMCPPolicies(
  role: "admin" | "viewer",
  telemetry: TelemetrySink
) {
  useEffect(() => {
    const dispose = configureWebMCP({
      onBeforeExecute: ({ annotations }) => {
        if (role === "viewer" && !annotations?.readOnlyHint) {
          return { allow: false, reason: "viewer_role_read_only" };
        }
        return { allow: true };
      },
      onAfterExecute: ({ toolName, outcome, durationMs }) => {
        telemetry.track("webmcp_tool_call", {
          toolName,
          outcome,
          durationMs: Math.round(durationMs),
        });
      },
      onToolError: ({ category, toolName, message }) => {
        telemetry.captureError(message, { category, toolName });
      },
      onRegistrationChange: ({ action, toolName, activeTools }) => {
        telemetry.track("webmcp_registration", {
          action,
          toolName,
          activeCount: activeTools.length,
        });
      },
    });

    return dispose;
  }, [role, telemetry]);
}
```

- **Latest call wins:** `configureWebMCP(...)` replaces the active hooks and returns a token-guarded `dispose()`. Calling an older `dispose()` after a newer call is a no-op; calling `dispose()` for the active config resets hooks to `{}` (it does not restore an earlier config).
- **Fail-closed `onBeforeExecute`:** Returning `{ allow: false, reason }` skips confirmation and `execute()` and returns `{ blocked: true, reason }`. If `onBeforeExecute` throws or rejects, execution is still blocked, `onToolError` receives `category: "execution_error"`, `onAfterExecute` receives `outcome: "blocked"`, and the agent receives `{ blocked: true, reason: "policy_error" }` with no internal error text or stack leaked.
- **Isolated observers:** Exceptions in `onAfterExecute`, `onToolError`, and `onRegistrationChange` are caught so they never corrupt tool return values or crash React.

## Browser Support, SSR & Legacy `<WebMCPProvider>`

- **Runtime detection order:** `document.modelContext` (Chrome 159+) -> `window.toolManager` (W3C Editor's Draft) -> optional legacy `navigator.modelContext` (off by default). On unsupported browsers (Safari, unflagged Firefox, older Chromium), hooks no-op safely with `isSupported: false` and `runtime: "unsupported"`.
- **Annotations allowlist:** Only the 4 standard W3C `ToolAnnotations` booleans (`readOnlyHint`, `consequentialHint`, `untrustedContentHint`, `debugging`) are forwarded; non-standard keys are stripped.
- **SSR & Next.js App Router:** `"use client";` stays on line 1 of both ESM and CJS builds, and browser globals are read only inside `useEffect`. Server rendering and initial client hydration both see `{ isSupported: false, runtime: "unsupported", activeTools: [] }` with zero hydration warnings.
- **Legacy-only `<WebMCPProvider>`:** You do not need `<WebMCPProvider>` for modern WebMCP. It exists solely to opt a subtree into deprecated `navigator.modelContext` via `allowLegacyNavigatorFallback={true}` (default `false`). All v0.1 provider props (`renderConfirm`, `onBeforeExecute`, `onAfterExecute`, `onToolError`, `onRegistrationChange`) were removed in v0.2.

```tsx
"use client";

import type { ReactNode } from "react";
import { WebMCPProvider } from "@webmcp-dev/react";

export function LegacyFallbackBoundary({ children }: { children: ReactNode }) {
  return (
    <WebMCPProvider allowLegacyNavigatorFallback={true}>
      {children}
    </WebMCPProvider>
  );
}
```

## API & Agent Payloads

| Export | Purpose |
| :--- | :--- |
| `useWebMCPTool(options)` | Register a tool tied to component mount, validate inputs, handle `pending` readiness and `requireConfirm`; returns `{ isRegistered, isSupported, error }` |
| `useWebMCPContext()` | SSR-safe browser runtime status and live tool list: `{ isSupported, runtime, activeTools }` |
| `configureWebMCP(config)` | Register local `onBeforeExecute`, `onAfterExecute`, `onToolError`, and `onRegistrationChange` hooks; returns `dispose()` |
| `<WebMCPConfirmHost renderConfirm? />` | Optional root mount for custom React confirmation modals (native `<dialog>` needs no host) |
| `<WebMCPProvider allowLegacyNavigatorFallback? />` | Legacy-only subtree opt-in for deprecated `navigator.modelContext` |

Structured non-success payloads returned to the calling agent:

| Case | Payload returned to agent |
| :--- | :--- |
| Input validation failed | `{ error: true, code: "VALIDATION_ERROR", message, issues }` |
| Blocked by `onBeforeExecute` | `{ blocked: true, reason }` (`reason: "policy_error"` if hook throws) |
| User declined, timed out, or aborted | `{ cancelled: true, reason: "user_declined" \| "timeout" \| "aborted" }` |
| `execute()` threw | `{ error: true, code: "EXECUTION_ERROR", message, stack? }` (`stack` in `development` only) |

## Try It Locally (Chrome 159+)

This repo includes an interactive React 19 Vite playground under `examples/vite-playground`:

```bash
pnpm install
pnpm playground
```

Open the local URL in Chrome 159+ with WebMCP testing enabled (`chrome://flags/#enable-webmcp-testing`, or launch with `--enable-features=WebMCP --enable-webmcp-testing`).

## License

MIT
