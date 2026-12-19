import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { getDefaultCoordinator } from "../react/context.js";
import type { ConfirmRenderProps, WebMCPConfirmHostProps } from "../types.js";
import { ConfirmDialog } from "./ConfirmDialog.js";
import type { ConfirmationQueue } from "./queue.js";

export interface ConfirmHostProps {
  queue: ConfirmationQueue;
  renderConfirm?: (props: ConfirmRenderProps) => ReactNode;
}

export function ConfirmHost({ queue, renderConfirm }: ConfirmHostProps) {
  const hostIdRef = useRef<symbol | null>(null);
  if (hostIdRef.current === null) {
    hostIdRef.current = Symbol("webmcp-confirm-host");
  }
  const hostId = hostIdRef.current;

  useEffect(() => {
    return queue.registerHost(hostId);
  }, [queue, hostId]);

  const active = useSyncExternalStore(
    queue.subscribe,
    () => (queue.isPrimaryHost(hostId) ? queue.getSnapshot() : null),
    queue.getServerSnapshot
  );

  if (!active) {
    return null;
  }

  const props: ConfirmRenderProps = {
    toolName: active.toolName,
    toolTitle: active.toolTitle,
    title: active.title,
    description: active.description,
    input: active.input,
    confirmLabel: active.confirmLabel,
    cancelLabel: active.cancelLabel,
    signal: active.signal,
    onConfirm: active.approve,
    onCancel: active.cancel,
  };

  if (typeof active.render === "function") {
    return <>{active.render(props)}</>;
  }

  if (typeof renderConfirm === "function") {
    return <>{renderConfirm(props)}</>;
  }

  return <ConfirmDialog {...props} />;
}

export function WebMCPConfirmHost({ renderConfirm }: WebMCPConfirmHostProps) {
  return (
    <ConfirmHost
      queue={getDefaultCoordinator().confirmationQueue}
      renderConfirm={renderConfirm}
    />
  );
}
