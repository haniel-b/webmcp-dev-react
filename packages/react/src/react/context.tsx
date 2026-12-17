import { createContext, useContext, useSyncExternalStore } from "react";
import { presentImperativeConfirmDialog } from "../confirm/imperative-dialog.js";
import { WebMCPCoordinator } from "../core/coordinator.js";
import type { RuntimeAdapter } from "../runtime/adapter.js";
import type { WebMCPContextValue, WebMCPRuntimeKind } from "../types.js";

export interface WebMCPInternalContextValue {
  readonly coordinator: WebMCPCoordinator;
  readonly adapter: RuntimeAdapter | null;
  readonly runtime: WebMCPRuntimeKind;
  readonly isSupported: boolean;
  readonly hasProvider: boolean;
  readonly allowLegacyNavigatorFallback: boolean;
}

let standaloneCoordinator: WebMCPCoordinator | null = null;

export function getStandaloneCoordinator(): WebMCPCoordinator {
  if (standaloneCoordinator === null) {
    standaloneCoordinator = new WebMCPCoordinator({
      fallbackPresenter: presentImperativeConfirmDialog,
    });
  }
  return standaloneCoordinator;
}

export const WebMCPContext = createContext<WebMCPInternalContextValue | null>(
  null
);

export function useWebMCPInternalContext(): WebMCPInternalContextValue {
  const ctx = useContext(WebMCPContext);
  if (ctx !== null) {
    return ctx;
  }
  return {
    coordinator: getStandaloneCoordinator(),
    adapter: null,
    runtime: "unsupported",
    isSupported: false,
    hasProvider: false,
    allowLegacyNavigatorFallback: false,
  };
}

export function useWebMCPContext(): WebMCPContextValue {
  const internal = useWebMCPInternalContext();
  const activeTools = useSyncExternalStore(
    internal.coordinator.subscribe,
    internal.coordinator.getActiveToolsSnapshot,
    internal.coordinator.getServerActiveToolsSnapshot
  );

  return {
    isSupported: internal.isSupported,
    runtime: internal.runtime,
    activeTools,
  };
}
