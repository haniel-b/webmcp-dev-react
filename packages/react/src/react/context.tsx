import {
  createContext,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { presentImperativeConfirmDialog } from "../confirm/imperative-dialog.js";
import { WebMCPCoordinator } from "../core/coordinator.js";
import {
  detectRuntimeAdapter,
  type RuntimeAdapter,
} from "../runtime/adapter.js";
import type { WebMCPContextValue, WebMCPRuntimeKind } from "../types.js";

export interface WebMCPInternalContextValue {
  readonly coordinator: WebMCPCoordinator;
  readonly adapter: RuntimeAdapter | null;
  readonly runtime: WebMCPRuntimeKind;
  readonly isSupported: boolean;
  readonly hasProvider: boolean;
  readonly allowLegacyNavigatorFallback: boolean;
}

let defaultCoordinator: WebMCPCoordinator | null = null;

export function getDefaultCoordinator(): WebMCPCoordinator {
  if (defaultCoordinator === null) {
    defaultCoordinator = new WebMCPCoordinator({
      fallbackPresenter: presentImperativeConfirmDialog,
    });
  }
  return defaultCoordinator;
}

export const getStandaloneCoordinator = getDefaultCoordinator;

export const WebMCPContext = createContext<WebMCPInternalContextValue | null>(
  null
);

export function useWebMCPInternalContext(): WebMCPInternalContextValue {
  const ctx = useContext(WebMCPContext);
  if (ctx !== null) {
    return ctx;
  }
  return {
    coordinator: getDefaultCoordinator(),
    adapter: null,
    runtime: "unsupported",
    isSupported: false,
    hasProvider: false,
    allowLegacyNavigatorFallback: false,
  };
}

export function useWebMCPContext(): WebMCPContextValue {
  const providerCtx = useContext(WebMCPContext);
  const [standaloneAdapter, setStandaloneAdapter] =
    useState<RuntimeAdapter | null>(null);

  useEffect(() => {
    if (providerCtx === null) {
      setStandaloneAdapter(
        detectRuntimeAdapter({ allowLegacyNavigatorFallback: false })
      );
    }
  }, [providerCtx]);

  const coordinator = providerCtx?.coordinator ?? getDefaultCoordinator();
  const activeTools = useSyncExternalStore(
    coordinator.subscribe,
    coordinator.getActiveToolsSnapshot,
    coordinator.getServerActiveToolsSnapshot
  );

  if (providerCtx !== null) {
    return {
      isSupported: providerCtx.isSupported,
      runtime: providerCtx.runtime,
      activeTools,
    };
  }

  return {
    isSupported: standaloneAdapter !== null,
    runtime: standaloneAdapter?.kind ?? "unsupported",
    activeTools,
  };
}
