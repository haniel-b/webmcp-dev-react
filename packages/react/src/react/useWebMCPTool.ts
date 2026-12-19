import { useEffect, useRef, useState } from "react";
import type { AcquireToolDescriptor } from "../core/coordinator.js";
import type { LiveToolHandler } from "../core/execute-pipeline.js";
import {
  detectRuntimeAdapter,
  type RuntimeAdapter,
} from "../runtime/adapter.js";
import { sanitizeToolAnnotations } from "../runtime/annotations.js";
import { canonicalStringify } from "../schema/normalize.js";
import { resolveToolSchema } from "../schema/resolve.js";
import type {
  ToolErrorEvent,
  UseWebMCPToolOptions,
  UseWebMCPToolResult,
} from "../types.js";
import { useWebMCPInternalContext } from "./context.js";

export function useWebMCPTool<
  TInput = Record<string, unknown>,
  TOutput = unknown,
>(options: UseWebMCPToolOptions<TInput, TOutput>): UseWebMCPToolResult {
  const {
    name,
    title,
    description,
    inputSchema,
    outputSchema,
    annotations,
    enabled = true,
    pending = false,
    requireConfirm,
    execute,
  } = options;

  const {
    coordinator,
    hasProvider,
    adapter: providerAdapter,
  } = useWebMCPInternalContext();

  const [standaloneAdapter, setStandaloneAdapter] =
    useState<RuntimeAdapter | null>(null);
  const [status, setStatus] = useState<{
    isRegistered: boolean;
    error: ToolErrorEvent | null;
  }>({ isRegistered: false, error: null });

  const ownerRef = useRef<symbol | null>(null);
  if (ownerRef.current === null) {
    ownerRef.current = Symbol(name);
  }

  useEffect(() => {
    if (!hasProvider) {
      setStandaloneAdapter(
        detectRuntimeAdapter({ allowLegacyNavigatorFallback: false })
      );
    }
  }, [hasProvider]);

  const adapter = hasProvider ? providerAdapter : standaloneAdapter;
  const sanitizedAnnotations = sanitizeToolAnnotations(
    annotations,
    requireConfirm
  );
  const inputResolution = resolveToolSchema(inputSchema, "input");
  const outputResolution =
    outputSchema !== undefined
      ? resolveToolSchema(outputSchema, "output")
      : null;

  const schemaError = !inputResolution.ok
    ? inputResolution.message
    : outputResolution !== null && !outputResolution.ok
      ? outputResolution.message
      : null;

  const descriptor: AcquireToolDescriptor | null =
    schemaError === null && inputResolution.ok
      ? {
          name,
          description,
          inputSchema: inputResolution.jsonSchema,
          ...(title !== undefined ? { title } : {}),
          ...(outputResolution !== null && outputResolution.ok
            ? { outputSchema: outputResolution.jsonSchema }
            : {}),
          ...(sanitizedAnnotations !== undefined
            ? { annotations: sanitizedAnnotations }
            : {}),
        }
      : null;

  const metadataKey = descriptor !== null ? canonicalStringify(descriptor) : null;

  const liveHandler: LiveToolHandler = {
    title,
    annotations: sanitizedAnnotations,
    requireConfirm,
    validate: inputResolution.ok
      ? inputResolution.validate
      : async () => ({
          ok: false,
          issues: [{ path: [], message: schemaError ?? "Invalid schema" }],
        }),
    execute: (input, context) => execute(input as TInput, context),
  };

  const committedRef = useRef({
    live: liveHandler,
    descriptor,
  });

  const lastReportedSchemaErrorRef = useRef<string | null>(null);
  const pendingRef = useRef<{
    adapter: RuntimeAdapter;
    resolve: () => void;
  } | null>(null);

  useEffect(() => {
    committedRef.current = {
      live: liveHandler,
      descriptor,
    };
    coordinator.updateLiveHandler(name, ownerRef.current!, liveHandler);
  });

  useEffect(() => {
    if (!enabled || schemaError === null) {
      lastReportedSchemaErrorRef.current = null;
      return;
    }

    const errorEvent: ToolErrorEvent = {
      category: "schema_invalid",
      toolName: name,
      message: schemaError,
    };

    const errorKey = `${name}\0${schemaError}`;
    if (lastReportedSchemaErrorRef.current !== errorKey) {
      lastReportedSchemaErrorRef.current = errorKey;
      coordinator.reportError(errorEvent);
    }

    setStatus({ isRegistered: false, error: errorEvent });
  }, [coordinator, enabled, name, schemaError]);

  useEffect(() => {
    if (schemaError !== null) {
      return;
    }

    const currentDescriptor = committedRef.current.descriptor;
    if (
      !enabled ||
      adapter === null ||
      currentDescriptor === null ||
      metadataKey === null
    ) {
      setStatus({ isRegistered: false, error: null });
      return;
    }

    let isEffectActive = true;
    const ownerId = ownerRef.current!;

    coordinator.acquire({
      ownerId,
      adapter,
      descriptor: currentDescriptor,
      live: committedRef.current.live,
      onStatusChange: (nextStatus) => {
        if (isEffectActive) {
          setStatus(nextStatus);
        }
      },
    });

    return () => {
      isEffectActive = false;
      coordinator.release(currentDescriptor.name, ownerId);
    };
  }, [coordinator, adapter, enabled, name, metadataKey, schemaError]);

  useEffect(() => {
    if (pending && adapter !== null) {
      const current = pendingRef.current;
      if (current !== null && current.adapter === adapter) {
        return;
      }

      let resolvePending!: () => void;
      const pendingPromise = new Promise<void>((resolve) => {
        resolvePending = resolve;
      });
      pendingRef.current = { adapter, resolve: resolvePending };
      adapter.waitForToolsUntil(pendingPromise);

      if (current !== null) {
        current.resolve();
      }
      return;
    }

    if (pendingRef.current !== null) {
      const prev = pendingRef.current;
      pendingRef.current = null;
      prev.resolve();
    }
  }, [adapter, pending]);

  useEffect(() => {
    return () => {
      if (pendingRef.current !== null) {
        const prev = pendingRef.current;
        pendingRef.current = null;
        prev.resolve();
      }
    };
  }, []);

  return {
    isRegistered: status.isRegistered,
    isSupported: adapter !== null,
    error: status.error,
  };
}
