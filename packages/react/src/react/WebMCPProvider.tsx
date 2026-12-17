import { useEffect, useMemo, useState } from "react";
import { ConfirmHost } from "../confirm/ConfirmHost.js";
import { presentImperativeConfirmDialog } from "../confirm/imperative-dialog.js";
import { WebMCPCoordinator } from "../core/coordinator.js";
import {
  detectRuntimeAdapter,
  type RuntimeAdapter,
} from "../runtime/adapter.js";
import type { WebMCPProviderProps } from "../types.js";
import { WebMCPContext, type WebMCPInternalContextValue } from "./context.js";

export function WebMCPProvider({
  children,
  allowLegacyNavigatorFallback = false,
  renderConfirm,
  onBeforeExecute,
  onAfterExecute,
  onToolError,
  onRegistrationChange,
}: WebMCPProviderProps) {
  const [coordinator] = useState(
    () =>
      new WebMCPCoordinator({
        hooks: {
          onBeforeExecute,
          onAfterExecute,
          onToolError,
          onRegistrationChange,
        },
        fallbackPresenter: presentImperativeConfirmDialog,
      })
  );

  const [adapter, setAdapter] = useState<RuntimeAdapter | null>(null);

  useEffect(() => {
    coordinator.setHooks({
      onBeforeExecute,
      onAfterExecute,
      onToolError,
      onRegistrationChange,
    });
  }, [
    coordinator,
    onBeforeExecute,
    onAfterExecute,
    onToolError,
    onRegistrationChange,
  ]);

  useEffect(() => {
    const detected = detectRuntimeAdapter({ allowLegacyNavigatorFallback });
    setAdapter(detected);
  }, [allowLegacyNavigatorFallback]);

  const contextValue = useMemo<WebMCPInternalContextValue>(
    () => ({
      coordinator,
      adapter,
      runtime: adapter ? adapter.kind : "unsupported",
      isSupported: adapter !== null,
      hasProvider: true,
      allowLegacyNavigatorFallback,
    }),
    [coordinator, adapter, allowLegacyNavigatorFallback]
  );

  return (
    <WebMCPContext.Provider value={contextValue}>
      {children}
      <ConfirmHost
        queue={coordinator.confirmationQueue}
        renderConfirm={renderConfirm}
      />
    </WebMCPContext.Provider>
  );
}
