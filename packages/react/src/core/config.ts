import { getDefaultCoordinator } from "../react/context.js";
import type { WebMCPConfig, WebMCPConfigDispose } from "../types.js";

interface ActiveConfigEntry {
  readonly token: symbol;
  readonly hooks: WebMCPConfig;
}

let activeConfig: ActiveConfigEntry | null = null;

export function configureWebMCP(config: WebMCPConfig): WebMCPConfigDispose {
  const token = Symbol("webmcp-config");
  const entry: ActiveConfigEntry = {
    token,
    hooks: { ...config },
  };
  activeConfig = entry;
  getDefaultCoordinator().setHooks(entry.hooks);

  return () => {
    if (activeConfig?.token === token) {
      activeConfig = null;
      getDefaultCoordinator().setHooks({});
    }
  };
}
