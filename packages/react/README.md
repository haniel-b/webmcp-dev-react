# `@webmcp-dev/react`

Drop-in, zero-dependency, Provider-free React & Next.js SDK for exposing typed, lifecycle-safe [W3C WebMCP](https://webmachinelearning.github.io/webmcp/) browser tools directly from your components.

- **Zero `<WebMCPProvider>` required:** `useWebMCPTool()`, `useWebMCPContext()`, `configureWebMCP(...)`, built-in native `<dialog>` confirmations, and `<WebMCPConfirmHost />` all work standalone out of the box
- **Zero runtime dependencies** (`< 12 KiB` gzipped minified ESM)
- **React 18.2+ & React 19** (`"use client";` preserved on line 1 of ESM & CJS bundles)
- **Zero-duplication schemas:** Zod v4, Zod v3.24+, Standard Schema v1, or raw JSON Schema Draft 2020-12 (`zod` is strictly optional)
- **Async tool readiness:** Advisory `waitForToolsUntil(promise)` for automatic in-flight `registerTool()` signaling and independent `pending?: boolean` loading states
- **Deterministic `AbortSignal` lifecycles:** Safe across Strict Mode double-mounts, in-flight unmounts, and route transitions without framework router imports
- **First-class HITL confirmation (`requireConfirm`):** Zero-wrapper native `<dialog>` UI, zero-wrapper per-tool `onConfirm`, optional `<WebMCPConfirmHost />`, FIFO queuing, `AbortSignal` dismissal, and optional `timeoutMs`
- **Zero network / zero telemetry:** Strictly local execution interceptors via `configureWebMCP(...)`

## Installation

```bash
pnpm add @webmcp-dev/react
# Optional: bring your existing Zod v3.24+ or Zod v4
pnpm add zod
```

Peer dependencies:
- `react`: `^18.2.0 || ^19.0.0` (required)
- `zod`: `^3.24.0 || ^4.0.0` (optional)

## Quick Start (Provider-Free)

No root `<WebMCPProvider>` is needed for modern WebMCP (`document.modelContext` and `window.toolManager`). Call `useWebMCPTool`, `useWebMCPContext`, and `requireConfirm` directly in any client component:

```tsx
"use client";

import { useState } from "react";
import { z } from "zod";
import { useWebMCPContext, useWebMCPTool } from "@webmcp-dev/react";

const exportInvoicesSchema = z.object({
  format: z.enum(["csv", "json"]).describe("File format for the export"),
  includeArchived: z.boolean().default(false).describe("Include archived rows"),
});

export function InvoicesToolbar() {
  const { isSupported, runtime, activeTools } = useWebMCPContext();
  const [lastExport, setLastExport] = useState<string | null>(null);

  const { isRegistered } = useWebMCPTool({
    name: "export_invoices",
    title: "Export Invoices",
    description: "Export visible workspace invoices",
    inputSchema: exportInvoicesSchema,
    annotations: { readOnlyHint: true },
    execute: async (input) => {
      setLastExport(input.format);
      return { exportedCount: 42, format: input.format, status: "ok" };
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
      WebMCP: {isSupported ? runtime : "unsupported"} | Registered:{" "}
      {String(isRegistered)} | Active: {activeTools.length} | Last:{" "}
      {lastExport ?? "none"}
    </div>
  );
}
```

## Async Tool Readiness (`pending` & `waitForToolsUntil`)

Browser agents can inspect available tools while your page is still fetching permissions or async data. `@webmcp-dev/react` signals readiness to the browser's advisory `waitForToolsUntil(promise)` API automatically in two ways, with zero `<WebMCPProvider>` required:

1. **Automatic in-flight registration readiness:** Whenever an enabled `useWebMCPTool` starts an async `registerTool()` call, the SDK passes a settlement promise to `waitForToolsUntil` immediately without delaying registration and resolves it cleanly when registration settles, rejects, or aborts.
2. **Independent component `pending?: boolean` (default `false`):** `pending` and `enabled` are completely independent:
   - `enabled` is the sole control over whether the tool registers (`registerTool`).
   - `pending: true` holds a single open `waitForToolsUntil` readiness promise across re-renders regardless of whether `enabled` is `false` or `true`, resolving immediately when `pending` becomes `false` or when the component unmounts.
   - Transitioning in one render from `{ pending: true, enabled: false }` to `{ pending: false, enabled: true }` performs a **zero-gap handover**: the new `registerTool()` readiness promise is enlisted before the `pending` promise resolves.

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

**Advisory fault isolation:** `waitForToolsUntil` is strictly advisory. On browsers without `waitForToolsUntil` (Safari, Firefox, or older Chromium), it is a completely silent no-op. If a host `waitForToolsUntil` throws or rejects, the SDK never calls `onToolError` and never delays `registerTool()`, emitting a `console.warn` only when `process.env.NODE_ENV !== "production"` and staying silent in production.

## Schemas: Zod v4, Zod v3.24+, Standard Schema v1 & Raw JSON Schema

`@webmcp-dev/react` converts schemas to JSON Schema Draft 2020-12 and validates agent inputs before confirmation or `execute()` runs:

1. **Omitted `inputSchema`:** Defaults to `{ type: "object", properties: {} }`.
2. **Standard JSON Schema v1 (`~standard.jsonSchema`):** Supports Zod v4.2+ and compatible Standard Schema v1 libraries directly with `{ target: "draft-2020-12" }`.
3. **Zod v4.0–v4.1 & Zod v3.24+:** Handled automatically by built-in zero-dependency AST converters (no `zod-to-json-schema` required).
4. **Raw JSON Schema Draft 2020-12:** Pass any plain JSON-serializable object when `zod` is not installed.

```tsx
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

> **Raw JSON Schema Validator Scope:** To keep the SDK strictly zero-dependency and CSP-safe (no `eval`, no `new Function`, no network `$ref` fetching), the built-in raw JSON Schema validator enforces the core Draft 2020-12 keyword set: `type`, `properties`, `required`, `additionalProperties`, `items`, `prefixItems`, `enum`, `const`, `minLength`, `maxLength`, `pattern`, `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `minItems`, `maxItems`, `allOf`, `anyOf`, `oneOf`, and `not`. It does **not** evaluate `$ref`, `patternProperties`, `uniqueItems`, or `format`. For complex refinements or recursive schemas, use Zod or a Standard Schema v1 validator.

## Human-in-the-Loop Confirmation (`requireConfirm` & `<WebMCPConfirmHost />`)

Setting `requireConfirm` gates `execute()` behind explicit human approval and automatically defaults `annotations.consequentialHint = true` (unless explicitly set to `false`). Concurrent prompts serialize in strict FIFO order.

Built-in native `<dialog>` confirmations and async per-tool `onConfirm` callbacks work with **zero wrapper components**. Mount the optional standalone `<WebMCPConfirmHost />` at your app root only when you want custom React JSX confirmation modals (`renderConfirm` or per-tool `requireConfirm.render`).

Override precedence:
1. Per-tool `onConfirm` callback (or function passed directly as `requireConfirm`) — zero wrapper required
2. Per-tool `requireConfirm.render` — rendered via `<WebMCPConfirmHost />`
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
      timeoutMs: 30_000, // Optional: no timeout by default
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

**Host ownership & safe fallback:** Mount a single `<WebMCPConfirmHost />` at your app root. If multiple instances mount simultaneously, only the first mounted (primary) host renders prompts (and a dev warning is emitted). If `requireConfirm.render` is used without a mounted `<WebMCPConfirmHost />`, or if the last host unmounts mid-prompt, the SDK safely falls back to the built-in native `<dialog>` so human confirmation is never bypassed or hung.

If declined, timed out, or aborted via `AbortSignal`, `execute()` is skipped and the agent receives `{ cancelled: true, reason: "user_declined" | "timeout" | "aborted" }`.

## Global Execution Interceptors (`configureWebMCP`)

Configure local policy gates and lifecycle observers imperatively via `configureWebMCP(...)` at module startup or inside a React `useEffect`, with zero `<WebMCPProvider>` and zero built-in network requests (`fetch`, `XMLHttpRequest`, `sendBeacon`, `WebSocket`, or `EventSource`):

```tsx
"use client";

import { useEffect } from "react";
import { configureWebMCP } from "@webmcp-dev/react";

export function useWebMCPPolicies(role: "admin" | "viewer") {
  useEffect(() => {
    const dispose = configureWebMCP({
      onBeforeExecute: ({ annotations }) => {
        if (role === "viewer" && !annotations?.readOnlyHint) {
          return { allow: false, reason: "viewer_role_read_only" };
        }
        return { allow: true };
      },
      onAfterExecute: ({ toolName, outcome, durationMs }) => {
        console.debug("[WebMCP]", toolName, outcome, `${durationMs.toFixed(1)}ms`);
      },
      onToolError: ({ category, toolName, message }) => {
        console.error("[WebMCP]", category, toolName, message);
      },
      onRegistrationChange: ({ action, toolName, activeTools }) => {
        console.debug("[WebMCP]", action, toolName, activeTools);
      },
    });

    return dispose;
  }, [role]);
}
```

- **Latest-wins disposal semantics:** Each `configureWebMCP(config)` call replaces the active global hooks and returns a token-guarded `dispose()` function. Calling a stale `dispose()` after a newer `configureWebMCP(...)` call is a safe no-op; calling `dispose()` for the active configuration resets hooks cleanly to `{}` (it does not restore an earlier configuration).
- **Fail-closed `onBeforeExecute`:** Returning `{ allow: false, reason }` skips confirmation and `execute()` and returns `{ blocked: true, reason }`. Throwing synchronously or rejecting asynchronously in `onBeforeExecute` also fails closed: confirmation and `execute()` are skipped, `onToolError` receives `category: "execution_error"`, `onAfterExecute` receives `outcome: "blocked"`, and the agent receives `{ blocked: true, reason: "policy_error" }` with zero internal exception details or stack traces leaked.
- **Fault-isolated observers:** Exceptions in `onAfterExecute`, `onToolError`, and `onRegistrationChange` are caught and isolated so they never corrupt resolved tool results or crash React.

## Browser Support, SSR & Legacy-Only `<WebMCPProvider>`

- **Runtime adapter priority:** `document.modelContext` (Chrome 159+) -> `window.toolManager` (W3C Editor's Draft) -> opt-in `navigator.modelContext` (disabled by default).
- **Legacy-only `<WebMCPProvider>`:** `<WebMCPProvider>` is **not** needed for modern WebMCP apps. It exists solely to opt a React subtree into deprecated `navigator.modelContext` fallback via `allowLegacyNavigatorFallback={true}` (default `false`). All v0.1 confirmation and interceptor props (`renderConfirm`, `onBeforeExecute`, `onAfterExecute`, `onToolError`, `onRegistrationChange`) were removed in v0.2.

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

- **Unsupported browsers (Safari, unflagged Firefox, older Chromium):** Safe no-op (`isSupported: false`, `runtime: "unsupported"`), zero runtime errors.
- **SSR & Next.js App Router Hydration:** Because the bundle preserves `"use client";` on line 1 and defers browser global detection to `useEffect`, `useWebMCPContext()`, `useWebMCPTool()`, `<WebMCPConfirmHost />`, and `<WebMCPProvider>` all evaluate safely during server rendering (`isSupported: false`, `runtime: "unsupported"`, `activeTools: []`) and match initial client hydration with zero hydration warnings before updating after mount.

## License

MIT
