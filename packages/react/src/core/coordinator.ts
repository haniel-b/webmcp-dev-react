import { presentImperativeConfirmDialog } from "../confirm/imperative-dialog.js";
import {
  ConfirmationQueue,
  type FallbackConfirmPresenter,
} from "../confirm/queue.js";
import type { RuntimeAdapter } from "../runtime/adapter.js";
import type {
  JsonSchemaObject,
  RegistrationChangeEvent,
  ToolErrorEvent,
  WebMCPToolAnnotations,
} from "../types.js";
import {
  isProductionEnv,
  runExecutePipeline,
  safeInvokeObserver,
  type ExecutePipelineHooks,
  type LiveToolHandler,
} from "./execute-pipeline.js";

export interface CoordinatorHooks extends ExecutePipelineHooks {
  onRegistrationChange?: (event: RegistrationChangeEvent) => void | Promise<void>;
}

export interface CoordinatorOptions {
  hooks?: CoordinatorHooks;
  fallbackPresenter?: FallbackConfirmPresenter | null;
}

export interface AcquireToolDescriptor {
  name: string;
  title?: string;
  description: string;
  inputSchema: JsonSchemaObject;
  outputSchema?: JsonSchemaObject;
  annotations?: WebMCPToolAnnotations;
}

export interface AcquireToolParams {
  ownerId: symbol;
  adapter: RuntimeAdapter;
  descriptor: AcquireToolDescriptor;
  live: LiveToolHandler;
  onStatusChange?: (status: {
    isRegistered: boolean;
    error: ToolErrorEvent | null;
  }) => void;
}

export interface AcquireToolResult {
  readonly accepted: boolean;
  readonly error: ToolErrorEvent | null;
}

interface ActiveToolSlot {
  readonly ownerId: symbol;
  readonly name: string;
  readonly controller: AbortController;
  readonly resolveReady: () => void;
  live: LiveToolHandler;
  registeredNotified: boolean;
}

const EMPTY_ACTIVE_TOOLS: readonly string[] = Object.freeze([]);

function isAbortError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === "AbortError" || err.message === "AbortError")
  );
}

export class WebMCPCoordinator {
  readonly confirmationQueue: ConfirmationQueue;
  private hooks: CoordinatorHooks;
  private readonly slots = new Map<string, ActiveToolSlot>();
  private readonly queues = new Map<string, Promise<void>>();
  private readonly listeners = new Set<() => void>();
  private activeToolsSnapshot: readonly string[] = EMPTY_ACTIVE_TOOLS;

  constructor(options: CoordinatorOptions = {}) {
    this.hooks = options.hooks ?? {};
    const fallbackPresenter =
      options.fallbackPresenter === undefined
        ? presentImperativeConfirmDialog
        : options.fallbackPresenter;
    this.confirmationQueue = new ConfirmationQueue({ fallbackPresenter });
  }

  setHooks(hooks: CoordinatorHooks): void {
    this.hooks = hooks;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly getActiveToolsSnapshot = (): readonly string[] => {
    return this.activeToolsSnapshot;
  };

  readonly getServerActiveToolsSnapshot = (): readonly string[] => {
    return EMPTY_ACTIVE_TOOLS;
  };

  reportError(event: ToolErrorEvent): void {
    safeInvokeObserver(this.hooks.onToolError, event);
  }

  updateLiveHandler(name: string, ownerId: symbol, live: LiveToolHandler): void {
    const slot = this.slots.get(name);
    if (slot && slot.ownerId === ownerId) {
      slot.live = live;
    }
  }

  acquire(params: AcquireToolParams): AcquireToolResult {
    const { ownerId, adapter, descriptor, live, onStatusChange } = params;
    const { name } = descriptor;

    const existing = this.slots.get(name);
    if (existing && existing.ownerId !== ownerId) {
      const errorEvent: ToolErrorEvent = {
        category: "duplicate_registration",
        toolName: name,
        message: `Tool "${name}" is already registered by another active component.`,
      };
      if (!isProductionEnv()) {
        console.warn(`[@webmcp-dev/react] ${errorEvent.message}`);
      }
      safeInvokeObserver(this.hooks.onToolError, errorEvent);
      onStatusChange?.({ isRegistered: false, error: errorEvent });
      return { accepted: false, error: errorEvent };
    }

    if (existing && existing.ownerId === ownerId) {
      this.release(name, ownerId);
    }

    const controller = new AbortController();
    let resolveReady!: () => void;
    const readyPromise = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });

    const slot: ActiveToolSlot = {
      ownerId,
      name,
      controller,
      resolveReady,
      live,
      registeredNotified: false,
    };

    this.slots.set(name, slot);
    adapter.waitForToolsUntil(readyPromise);

    this.enqueue(name, async () => {
      try {
        if (controller.signal.aborted || this.slots.get(name) !== slot) {
          return;
        }

        await adapter.registerTool(
          {
            name: descriptor.name,
            title: descriptor.title,
            description: descriptor.description,
            inputSchema: descriptor.inputSchema,
            outputSchema: descriptor.outputSchema,
            annotations: descriptor.annotations,
            execute: (rawInput, context) =>
              runExecutePipeline({
                toolName: descriptor.name,
                rawInput,
                invocationSignal: context.signal,
                registrationSignal: controller.signal,
                live: slot.live,
                confirmationQueue: this.confirmationQueue,
                hooks: this.hooks,
              }),
          },
          controller.signal
        );

        if (controller.signal.aborted || this.slots.get(name) !== slot) {
          return;
        }

        slot.registeredNotified = true;
        this.rebuildActiveTools();
        safeInvokeObserver(this.hooks.onRegistrationChange, {
          action: "registered",
          toolName: name,
          activeTools: this.activeToolsSnapshot,
        });
        onStatusChange?.({ isRegistered: true, error: null });
      } catch (err) {
        if (controller.signal.aborted || isAbortError(err)) {
          return;
        }

        if (this.slots.get(name) === slot) {
          this.slots.delete(name);
          this.rebuildActiveTools();
        }

        const errorEvent: ToolErrorEvent = {
          category: "execution_error",
          toolName: name,
          message:
            err instanceof Error
              ? err.message
              : `Failed to register tool "${name}"`,
          error: err,
        };
        safeInvokeObserver(this.hooks.onToolError, errorEvent);
        onStatusChange?.({ isRegistered: false, error: errorEvent });
      } finally {
        resolveReady();
      }
    });

    return { accepted: true, error: null };
  }

  release(name: string, ownerId: symbol): void {
    const slot = this.slots.get(name);
    if (!slot || slot.ownerId !== ownerId) {
      return;
    }

    this.slots.delete(name);
    slot.controller.abort();
    slot.resolveReady();

    this.enqueue(name, async () => {
      if (slot.registeredNotified) {
        slot.registeredNotified = false;
        this.rebuildActiveTools();
        safeInvokeObserver(this.hooks.onRegistrationChange, {
          action: "unregistered",
          toolName: name,
          activeTools: this.activeToolsSnapshot,
        });
      }
    });
  }

  async waitForIdle(name?: string): Promise<void> {
    if (name !== undefined) {
      const chain = this.queues.get(name);
      if (chain) {
        await chain;
      }
      return;
    }
    await Promise.all(Array.from(this.queues.values()));
  }

  private enqueue(name: string, task: () => Promise<void>): void {
    const previous = this.queues.get(name);
    let taskPromise: Promise<void>;
    if (previous === undefined) {
      try {
        taskPromise = task();
      } catch {
        taskPromise = Promise.resolve();
      }
    } else {
      taskPromise = previous
        .catch(() => {
          // Never allow a prior rejection to break queue serialization
        })
        .then(task);
    }

    const next = taskPromise.catch(() => {
      // All errors are handled inside task; guarantee zero unhandled rejections
    });

    this.queues.set(name, next);
    void next.finally(() => {
      if (this.queues.get(name) === next) {
        this.queues.delete(name);
      }
    });
  }

  private rebuildActiveTools(): void {
    const active: string[] = [];
    for (const [toolName, slot] of this.slots.entries()) {
      if (slot.registeredNotified) {
        active.push(toolName);
      }
    }
    this.activeToolsSnapshot =
      active.length === 0 ? EMPTY_ACTIVE_TOOLS : Object.freeze(active);
    for (const listener of this.listeners) {
      listener();
    }
  }
}
