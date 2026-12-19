import type { ReactNode } from "react";
import type {
  CancelReason,
  ConfirmCallback,
  ConfirmOptions,
  ConfirmRenderProps,
  RequireConfirmOption,
} from "../types.js";

export type ConfirmationResult =
  | { readonly approved: true }
  | {
      readonly approved: false;
      readonly reason: CancelReason;
      readonly error?: unknown;
    };

export interface ConfirmationRequest {
  toolName: string;
  toolTitle?: string;
  input: unknown;
  signal: AbortSignal;
  requireConfirm: RequireConfirmOption;
  onError?: (error: unknown) => void;
}

export interface ActiveConfirmation {
  readonly id: number;
  readonly toolName: string;
  readonly toolTitle?: string;
  readonly title: string;
  readonly description: string;
  readonly input: unknown;
  readonly confirmLabel: string;
  readonly cancelLabel: string;
  readonly signal: AbortSignal;
  readonly render?: (props: ConfirmRenderProps) => ReactNode;
  readonly approve: () => void;
  readonly cancel: () => void;
}

export type FallbackConfirmPresenter = (
  active: ActiveConfirmation
) => () => void;

export interface ConfirmationQueueOptions {
  fallbackPresenter?: FallbackConfirmPresenter | null;
}

interface QueuedEntry {
  readonly id: number;
  readonly toolName: string;
  readonly toolTitle?: string;
  readonly title: string;
  readonly description: string;
  readonly input: unknown;
  readonly confirmLabel: string;
  readonly cancelLabel: string;
  readonly signal: AbortSignal;
  readonly timeoutMs?: number;
  readonly onConfirm?: ConfirmCallback;
  readonly render?: (props: ConfirmRenderProps) => ReactNode;
  readonly onError?: (error: unknown) => void;
  readonly resolve: (result: ConfirmationResult) => void;
  settled: boolean;
  timer?: ReturnType<typeof setTimeout>;
  abortListener?: () => void;
  cleanupPresenter?: () => void;
}

const MAX_PREVIEW_CHARS = 2000;

function isQueueProductionEnv(): boolean {
  const proc = (globalThis as { process?: { env?: { NODE_ENV?: string } } })
    .process;
  return proc?.env?.NODE_ENV === "production";
}

export function formatConfirmInputPreview(
  input: unknown,
  maxLength: number = MAX_PREVIEW_CHARS
): string {
  let serialized: string;
  try {
    const seen = new WeakSet<object>();
    const json = JSON.stringify(
      input,
      (_key, value: unknown) => {
        if (typeof value === "bigint") {
          return value.toString();
        }
        if (typeof value === "object" && value !== null) {
          if (seen.has(value)) {
            return "[Circular]";
          }
          seen.add(value);
        }
        return value;
      },
      2
    );
    serialized = json === undefined ? String(input) : json;
  } catch {
    serialized = String(input);
  }

  if (serialized.length > maxLength) {
    return `${serialized.slice(0, maxLength)}… (truncated)`;
  }
  return serialized;
}

function normalizeConfirmConfig(
  toolName: string,
  toolTitle: string | undefined,
  requireConfirm: RequireConfirmOption
): {
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel: string;
  timeoutMs?: number;
  onConfirm?: ConfirmCallback;
  render?: (props: ConfirmRenderProps) => ReactNode;
} {
  const defaultTitle = `Confirm ${toolTitle ?? toolName}`;
  const defaultDescription = `Allow agent to run "${toolName}"?`;

  if (typeof requireConfirm === "function") {
    return {
      title: defaultTitle,
      description: defaultDescription,
      confirmLabel: "Confirm",
      cancelLabel: "Cancel",
      onConfirm: requireConfirm,
    };
  }

  if (typeof requireConfirm === "object" && requireConfirm !== null) {
    const opts: ConfirmOptions = requireConfirm;
    return {
      title: opts.title ?? defaultTitle,
      description: opts.description ?? defaultDescription,
      confirmLabel: opts.confirmLabel ?? "Confirm",
      cancelLabel: opts.cancelLabel ?? "Cancel",
      timeoutMs: opts.timeoutMs,
      onConfirm: opts.onConfirm,
      render: opts.render,
    };
  }

  return {
    title: defaultTitle,
    description: defaultDescription,
    confirmLabel: "Confirm",
    cancelLabel: "Cancel",
  };
}

export class ConfirmationQueue {
  private nextId = 1;
  private active: QueuedEntry | null = null;
  private activeSnapshot: ActiveConfirmation | null = null;
  private readonly pending: QueuedEntry[] = [];
  private readonly listeners = new Set<() => void>();
  private readonly hosts: symbol[] = [];
  private readonly fallbackPresenter: FallbackConfirmPresenter | null;

  constructor(options: ConfirmationQueueOptions = {}) {
    this.fallbackPresenter = options.fallbackPresenter ?? null;
  }

  registerHost(hostId: symbol): () => void {
    if (!this.hosts.includes(hostId)) {
      this.hosts.push(hostId);
    }

    if (this.hosts.length > 1 && !isQueueProductionEnv()) {
      console.warn(
        "[@webmcp-dev/react] Multiple <WebMCPConfirmHost /> instances are mounted. Only the primary host will render confirmation prompts."
      );
    }

    if (this.active !== null && this.activeSnapshot !== null) {
      if (this.active.cleanupPresenter !== undefined) {
        const teardown = this.active.cleanupPresenter;
        this.active.cleanupPresenter = undefined;
        try {
          teardown();
        } catch {
          // Presenter teardown must not break host takeover
        }
      }
      this.notify();
    }

    return () => {
      const idx = this.hosts.indexOf(hostId);
      if (idx === -1) {
        return;
      }
      this.hosts.splice(idx, 1);

      if (this.active !== null && this.activeSnapshot !== null) {
        if (this.hosts.length === 0) {
          if (
            this.active.cleanupPresenter === undefined &&
            this.fallbackPresenter !== null
          ) {
            this.active.cleanupPresenter = this.fallbackPresenter(
              this.activeSnapshot
            );
          }
        } else if (idx === 0) {
          this.notify();
        }
      }
    };
  }

  isPrimaryHost(hostId: symbol): boolean {
    return this.hosts.length > 0 && this.hosts[0] === hostId;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly getSnapshot = (): ActiveConfirmation | null => {
    return this.activeSnapshot;
  };

  readonly getServerSnapshot = (): ActiveConfirmation | null => {
    return null;
  };

  get pendingCount(): number {
    return this.pending.length;
  }

  request(req: ConfirmationRequest): Promise<ConfirmationResult> {
    if (req.signal.aborted) {
      return Promise.resolve({ approved: false, reason: "aborted" });
    }

    const config = normalizeConfirmConfig(
      req.toolName,
      req.toolTitle,
      req.requireConfirm
    );

    return new Promise<ConfirmationResult>((resolve) => {
      const entry: QueuedEntry = {
        id: this.nextId++,
        toolName: req.toolName,
        toolTitle: req.toolTitle,
        title: config.title,
        description: config.description,
        input: req.input,
        confirmLabel: config.confirmLabel,
        cancelLabel: config.cancelLabel,
        signal: req.signal,
        timeoutMs: config.timeoutMs,
        onConfirm: config.onConfirm,
        render: config.render,
        onError: req.onError,
        resolve,
        settled: false,
      };

      const onAbort = (): void => {
        if (entry.settled) {
          return;
        }
        if (this.active === entry) {
          this.settleActive({ approved: false, reason: "aborted" });
        } else {
          const idx = this.pending.indexOf(entry);
          if (idx !== -1) {
            this.pending.splice(idx, 1);
          }
          this.cleanupEntry(entry);
          entry.settled = true;
          entry.resolve({ approved: false, reason: "aborted" });
        }
      };

      entry.abortListener = onAbort;
      entry.signal.addEventListener("abort", onAbort, { once: true });

      this.pending.push(entry);
      this.activateNext();
    });
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  private cleanupEntry(entry: QueuedEntry): void {
    if (entry.timer !== undefined) {
      clearTimeout(entry.timer);
      entry.timer = undefined;
    }
    if (entry.abortListener !== undefined) {
      entry.signal.removeEventListener("abort", entry.abortListener);
      entry.abortListener = undefined;
    }
    if (entry.cleanupPresenter !== undefined) {
      const fn = entry.cleanupPresenter;
      entry.cleanupPresenter = undefined;
      try {
        fn();
      } catch {
        // Presenter teardown must not break queue progression
      }
    }
  }

  private settleActive(result: ConfirmationResult): void {
    const entry = this.active;
    if (entry === null || entry.settled) {
      return;
    }

    entry.settled = true;
    this.active = null;
    this.activeSnapshot = null;
    this.cleanupEntry(entry);
    this.notify();
    entry.resolve(result);
    this.activateNext();
  }

  private activateNext(): void {
    while (this.active === null && this.pending.length > 0) {
      const entry = this.pending.shift()!;
      if (entry.settled) {
        continue;
      }
      if (entry.signal.aborted) {
        this.cleanupEntry(entry);
        entry.settled = true;
        entry.resolve({ approved: false, reason: "aborted" });
        continue;
      }

      this.active = entry;

      if (
        typeof entry.timeoutMs === "number" &&
        Number.isFinite(entry.timeoutMs) &&
        entry.timeoutMs > 0
      ) {
        entry.timer = setTimeout(() => {
          if (this.active === entry && !entry.settled) {
            this.settleActive({ approved: false, reason: "timeout" });
          }
        }, entry.timeoutMs);
      }

      // Precedence 1: per-tool onConfirm callback runs inside the active FIFO slot
      if (typeof entry.onConfirm === "function") {
        this.activeSnapshot = null;
        this.notify();

        const callback = entry.onConfirm;
        Promise.resolve()
          .then(() =>
            callback({
              toolName: entry.toolName,
              toolTitle: entry.toolTitle,
              title: entry.title,
              description: entry.description,
              input: entry.input,
              signal: entry.signal,
            })
          )
          .then(
            (approved) => {
              if (this.active === entry && !entry.settled) {
                this.settleActive(
                  approved
                    ? { approved: true }
                    : { approved: false, reason: "user_declined" }
                );
              }
            },
            (err: unknown) => {
              if (entry.onError) {
                try {
                  entry.onError(err);
                } catch {
                  // Fault-isolate error callback
                }
              }
              if (this.active === entry && !entry.settled) {
                this.settleActive({
                  approved: false,
                  reason: "user_declined",
                  error: err,
                });
              }
            }
          );
        return;
      }

      // Precedence 2-4: UI prompt rendered by <ConfirmHost /> or standalone presenter
      const snapshot: ActiveConfirmation = {
        id: entry.id,
        toolName: entry.toolName,
        toolTitle: entry.toolTitle,
        title: entry.title,
        description: entry.description,
        input: entry.input,
        confirmLabel: entry.confirmLabel,
        cancelLabel: entry.cancelLabel,
        signal: entry.signal,
        render: entry.render,
        approve: () => {
          if (this.active === entry) {
            this.settleActive({ approved: true });
          }
        },
        cancel: () => {
          if (this.active === entry) {
            this.settleActive({ approved: false, reason: "user_declined" });
          }
        },
      };

      this.activeSnapshot = snapshot;

      if (this.hosts.length > 0) {
        this.notify();
      } else {
        if (typeof entry.render === "function" && !isQueueProductionEnv()) {
          console.warn(
            "[@webmcp-dev/react] requireConfirm.render was provided without a mounted <WebMCPConfirmHost />. Falling back to the built-in native <dialog>. Mount <WebMCPConfirmHost /> to render custom JSX confirmation modals."
          );
        }
        if (this.fallbackPresenter !== null) {
          entry.cleanupPresenter = this.fallbackPresenter(snapshot);
        }
      }
      return;
    }
  }
}
