import {
  formatConfirmInputPreview,
  type ActiveConfirmation,
} from "./queue.js";

const noop = (): void => {};

export function presentImperativeConfirmDialog(
  active: ActiveConfirmation
): () => void {
  if (typeof document === "undefined" || !document.body) {
    active.cancel();
    return noop;
  }

  const dialog = document.createElement("dialog");
  const titleId = `webmcp-confirm-title-${active.id}`;
  const descId = `webmcp-confirm-desc-${active.id}`;

  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-labelledby", titleId);
  dialog.setAttribute("aria-describedby", descId);
  dialog.setAttribute("data-webmcp-confirm-dialog", "imperative");

  const heading = document.createElement("h2");
  heading.id = titleId;
  heading.textContent = active.title;

  const description = document.createElement("p");
  description.id = descId;
  description.textContent = active.description;

  const toolMeta = document.createElement("div");
  toolMeta.textContent = `Tool: ${active.toolName}`;

  const preview = document.createElement("pre");
  preview.setAttribute("data-webmcp-confirm-preview", "true");
  preview.textContent = formatConfirmInputPreview(active.input);

  const actions = document.createElement("div");

  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.textContent = active.cancelLabel;

  const confirmBtn = document.createElement("button");
  confirmBtn.type = "button";
  confirmBtn.textContent = active.confirmLabel;

  const onCancelClick = (): void => {
    active.cancel();
  };
  const onConfirmClick = (): void => {
    active.approve();
  };
  const onDialogCancel = (event: Event): void => {
    event.preventDefault();
    active.cancel();
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      active.cancel();
    }
  };

  cancelBtn.addEventListener("click", onCancelClick);
  confirmBtn.addEventListener("click", onConfirmClick);
  dialog.addEventListener("cancel", onDialogCancel);

  actions.appendChild(cancelBtn);
  actions.appendChild(confirmBtn);
  dialog.appendChild(heading);
  dialog.appendChild(description);
  dialog.appendChild(toolMeta);
  dialog.appendChild(preview);
  dialog.appendChild(actions);

  document.body.appendChild(dialog);

  const supportsShowModal = typeof dialog.showModal === "function";
  if (supportsShowModal) {
    if (!dialog.open) {
      dialog.showModal();
    }
  } else {
    dialog.setAttribute("open", "");
    document.addEventListener("keydown", onKeyDown);
  }

  let cleaned = false;
  return (): void => {
    if (cleaned) {
      return;
    }
    cleaned = true;
    cancelBtn.removeEventListener("click", onCancelClick);
    confirmBtn.removeEventListener("click", onConfirmClick);
    dialog.removeEventListener("cancel", onDialogCancel);
    if (!supportsShowModal) {
      document.removeEventListener("keydown", onKeyDown);
    }
    if (typeof dialog.close === "function" && dialog.open) {
      dialog.close();
    } else {
      dialog.removeAttribute("open");
    }
    dialog.remove();
  };
}
