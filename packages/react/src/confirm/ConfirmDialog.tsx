import { useEffect, useId, useRef } from "react";
import type { ConfirmRenderProps } from "../types.js";
import { formatConfirmInputPreview } from "./queue.js";

export function ConfirmDialog({
  toolName,
  title,
  description,
  input,
  confirmLabel,
  cancelLabel,
  onConfirm,
  onCancel,
}: ConfirmRenderProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const descriptionId = useId();
  const preview = formatConfirmInputPreview(input);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }

    const supportsShowModal = typeof dialog.showModal === "function";
    if (supportsShowModal) {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else {
      dialog.setAttribute("open", "");
    }

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCancel();
      }
    };

    if (!supportsShowModal && typeof document !== "undefined") {
      document.addEventListener("keydown", handleKeyDown);
    }

    return () => {
      if (!supportsShowModal && typeof document !== "undefined") {
        document.removeEventListener("keydown", handleKeyDown);
      }
      if (typeof dialog.close === "function" && dialog.open) {
        dialog.close();
      } else {
        dialog.removeAttribute("open");
      }
    };
  }, [onCancel]);

  return (
    <dialog
      ref={dialogRef}
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      data-webmcp-confirm-dialog="true"
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
      style={{
        maxWidth: "32rem",
        width: "calc(100% - 2rem)",
        padding: "1.25rem",
        borderRadius: "0.5rem",
        border: "1px solid #d1d5db",
      }}
    >
      <h2 id={titleId} style={{ margin: "0 0 0.5rem", fontSize: "1.125rem" }}>
        {title}
      </h2>
      <p id={descriptionId} style={{ margin: "0 0 0.75rem" }}>
        {description}
      </p>
      <div style={{ margin: "0 0 0.5rem", fontSize: "0.875rem" }}>
        Tool: <code>{toolName}</code>
      </div>
      <pre
        data-webmcp-confirm-preview="true"
        style={{
          margin: "0 0 1rem",
          padding: "0.75rem",
          overflow: "auto",
          maxHeight: "14rem",
          background: "#f3f4f6",
          borderRadius: "0.375rem",
          fontSize: "0.8125rem",
          whiteSpace: "pre-wrap",
          wordBreak: "break-word",
        }}
      >
        {preview}
      </pre>
      <div
        style={{
          display: "flex",
          justifyContent: "flex-end",
          gap: "0.5rem",
        }}
      >
        <button type="button" onClick={onCancel}>
          {cancelLabel}
        </button>
        <button type="button" onClick={onConfirm} autoFocus>
          {confirmLabel}
        </button>
      </div>
    </dialog>
  );
}
