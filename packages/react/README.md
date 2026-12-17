# `@webmcp-dev/react`

Drop-in, zero-dependency React & Next.js SDK for exposing typed, lifecycle-safe [W3C WebMCP](https://webmachinelearning.github.io/webmcp/) browser tools directly from your components.

- **Zero runtime dependencies** (`< 8 KB` gzipped ESM)
- **React 18.2+ & React 19** (`"use client";` preserved on line 1 of ESM & CJS bundles)
- **Zero-duplication schemas:** Zod v4, Zod v3.24+, Standard Schema v1, or raw JSON Schema Draft 2020-12 (`zod` is strictly optional)
- **Deterministic `AbortSignal` lifecycles:** Safe across Strict Mode double-mounts, in-flight unmounts, and route transitions without framework router imports
- **First-class HITL confirmation (`requireConfirm`):** Accessible native `<dialog>` UI, provider/per-tool overrides, FIFO queuing, `AbortSignal` dismissal, and optional `timeoutMs`
- **Zero network / zero telemetry:** Strictly local execution interceptors (`onBeforeExecute`, `onAfterExecute`, `onToolError`, `onRegistrationChange`)

## Installation

```bash
pnpm add @webmcp-dev/react
# Optional: bring your existing Zod v3.24+ or Zod v4
pnpm add zod
```

Peer dependencies:
- `react`: `^18.2.0 || ^19.0.0` (required)
- `zod`: `^3.24.0 || ^4.0.0` (optional)

## Next.js App Router Setup

Wrap your client root layout (or feature subtree) in `<WebMCPProvider>`. Because the bundle preserves `"use client";` on line 1 and defers browser detection to `useEffect`, SSR and hydration complete with zero mismatches.

```tsx
"use client";

import type { ReactNode } from "react";
import { WebMCPProvider } from "@webmcp-dev/react";

export function Providers({ children }: { children: ReactNode }) {
  return (
    <WebMCPProvider
      onToolError={(event) => {
        console.error("[WebMCP]", event.category, event.toolName, event.message);
      }}
    >
      {children}
    </WebMCPProvider>
  );
}
```

## Quick Start (`useWebMCPTool` + `useWebMCPContext`)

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

  return (
    <div>
      WebMCP: {isSupported ? runtime : "unsupported"} | Registered:{" "}
      {String(isRegistered)} | Active: {activeTools.length} | Last:{" "}
      {lastExport ?? "none"}
    </div>
  );
}
```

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

## Human-in-the-Loop Confirmation (`requireConfirm`)

Setting `requireConfirm` gates `execute()` behind explicit human approval inside React and automatically defaults `annotations.consequentialHint = true` (unless explicitly set to `false`). Concurrent prompts serialize in strict FIFO order.

Override precedence:
1. Per-tool `onConfirm` callback (or function passed directly as `requireConfirm`)
2. Per-tool `ConfirmOptions.render`
3. Provider `<WebMCPProvider renderConfirm={...}>`
4. Built-in accessible native `<dialog>` (or standalone DOM `<dialog>` if no `<WebMCPProvider>` is mounted)

```tsx
import type { ReactNode } from "react";
import { WebMCPProvider, useWebMCPTool } from "@webmcp-dev/react";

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

export function AppWithCustomModal({ children }: { children: ReactNode }) {
  return (
    <WebMCPProvider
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
    >
      {children}
    </WebMCPProvider>
  );
}
```

If declined, timed out, or aborted via `AbortSignal`, `execute()` is skipped and the agent receives `{ cancelled: true, reason: "user_declined" | "timeout" | "aborted" }`.

## Local Execution Interceptors & Zero-Network Guarantee

`<WebMCPProvider>` exposes strictly local callbacks with zero built-in network requests (`fetch`, `XMLHttpRequest`, `sendBeacon`, `WebSocket`, or `EventSource`):

```tsx
import type { ReactNode } from "react";
import { WebMCPProvider } from "@webmcp-dev/react";

export function PolicyWrappedApp({
  role,
  children,
}: {
  role: "admin" | "viewer";
  children: ReactNode;
}) {
  return (
    <WebMCPProvider
      onBeforeExecute={({ annotations }) => {
        if (role === "viewer" && !annotations?.readOnlyHint) {
          return { allow: false, reason: "viewer_role_read_only" };
        }
        return { allow: true };
      }}
      onAfterExecute={({ toolName, outcome, durationMs }) => {
        console.debug("[WebMCP]", toolName, outcome, `${durationMs.toFixed(1)}ms`);
      }}
      onRegistrationChange={({ action, toolName, activeTools }) => {
        console.debug("[WebMCP]", action, toolName, activeTools);
      }}
    >
      {children}
    </WebMCPProvider>
  );
}
```

- `onBeforeExecute` is **fail-closed**: throwing or rejecting blocks confirmation and `execute()`.
- `onAfterExecute`, `onToolError`, and `onRegistrationChange` are **fault-isolated**: observer exceptions never corrupt resolved tool results or crash React.

## Browser Support, Legacy Fallback & SSR Behavior

- **Runtime adapter priority:** `document.modelContext` (Chrome 159+) -> `window.toolManager` (W3C Editor's Draft) -> opt-in `navigator.modelContext` (disabled by default; enable via `<WebMCPProvider allowLegacyNavigatorFallback={true}>`).
- **Unsupported browsers (Safari, unflagged Firefox, older Chromium):** Safe no-op (`isSupported: false`), zero runtime errors.
- **SSR & Hydration:** `isSupported` is `false` during server rendering and initial client hydration, then updates in `useEffect` after mount so Next.js App Router hydrates cleanly without warnings.

## License

MIT
