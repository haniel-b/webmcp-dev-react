import { useSyncExternalStore, type ReactNode } from "react";
import type { ConfirmRenderProps } from "../types.js";
import { ConfirmDialog } from "./ConfirmDialog.js";
import type { ConfirmationQueue } from "./queue.js";

export interface ConfirmHostProps {
  queue: ConfirmationQueue;
  renderConfirm?: (props: ConfirmRenderProps) => ReactNode;
}

export function ConfirmHost({ queue, renderConfirm }: ConfirmHostProps) {
  const active = useSyncExternalStore(
    queue.subscribe,
    queue.getSnapshot,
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
