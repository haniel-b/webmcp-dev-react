import { useEffect, useMemo, useState } from "react";
import {
  detectRuntimeAdapter,
  type RuntimeAdapter,
} from "../runtime/adapter.js";
import type { WebMCPProviderProps } from "../types.js";
import {
  getDefaultCoordinator,
  WebMCPContext,
  type WebMCPInternalContextValue,
} from "./context.js";

export function WebMCPProvider({
  children,
  allowLegacyNavigatorFallback = false,
}: WebMCPProviderProps) {
  const coordinator = getDefaultCoordinator();
  const [adapter, setAdapter] = useState<RuntimeAdapter | null>(null);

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
    </WebMCPContext.Provider>
  );
}
