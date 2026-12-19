import type { ConfirmationQueue } from "../confirm/queue.js";
import { combineAbortSignals } from "../runtime/adapter.js";
import type { ResolvedSchemaValidator } from "../schema/resolve.js";
import type {
  AfterExecuteEvent,
  BeforeExecuteDecision,
  BeforeExecuteEvent,
  CancelledPayload,
  ExecutionErrorPayload,
  PolicyBlockedPayload,
  RequireConfirmOption,
  ToolErrorEvent,
  ToolExecuteContext,
  ValidationErrorPayload,
  WebMCPToolAnnotations,
} from "../types.js";

export interface ExecutePipelineHooks {
  onBeforeExecute?: (
    event: BeforeExecuteEvent
  ) => BeforeExecuteDecision | Promise<BeforeExecuteDecision>;
  onAfterExecute?: (event: AfterExecuteEvent) => void | Promise<void>;
  onToolError?: (event: ToolErrorEvent) => void | Promise<void>;
}

export interface LiveToolHandler {
  title?: string;
  annotations?: WebMCPToolAnnotations;
  requireConfirm?: RequireConfirmOption;
  validate: ResolvedSchemaValidator<unknown>;
  execute: (
    input: unknown,
    context: ToolExecuteContext
  ) => unknown | Promise<unknown>;
}

export interface ExecutePipelineParams {
  toolName: string;
  rawInput: unknown;
  invocationSignal: AbortSignal;
  registrationSignal: AbortSignal;
  live: LiveToolHandler;
  confirmationQueue: ConfirmationQueue;
  hooks: ExecutePipelineHooks;
}

export function isDevelopmentEnv(): boolean {
  const proc = (globalThis as { process?: { env?: { NODE_ENV?: string } } })
    .process;
  return proc?.env?.NODE_ENV === "development";
}

export function isProductionEnv(): boolean {
  const proc = (globalThis as { process?: { env?: { NODE_ENV?: string } } })
    .process;
  return proc?.env?.NODE_ENV === "production";
}

function nowMs(): number {
  if (
    typeof performance !== "undefined" &&
    typeof performance.now === "function"
  ) {
    return performance.now();
  }
  return Date.now();
}

export function safeInvokeObserver<T>(
  observer: ((event: T) => void | Promise<void>) | undefined,
  event: T
): void {
  if (typeof observer !== "function") {
    return;
  }
  try {
    const result = observer(event);
    if (
      result !== null &&
      result !== undefined &&
      typeof (result as Promise<void>).catch === "function"
    ) {
      (result as Promise<void>).catch(() => {
        // Fault-isolate async observer rejections
      });
    }
  } catch {
    // Fault-isolate synchronous observer throws
  }
}

function createExecutionErrorPayload(err: unknown): ExecutionErrorPayload {
  const message =
    err instanceof Error ? err.message : typeof err === "string" ? err : String(err);

  const payload: ExecutionErrorPayload = {
    error: true,
    code: "EXECUTION_ERROR",
    message,
  };

  if (isDevelopmentEnv() && err instanceof Error && typeof err.stack === "string") {
    payload.stack = err.stack;
  }

  return payload;
}

export async function runExecutePipeline(
  params: ExecutePipelineParams
): Promise<unknown> {
  const {
    toolName,
    rawInput,
    invocationSignal,
    registrationSignal,
    live,
    confirmationQueue,
    hooks,
  } = params;

  const startedAt = nowMs();
  const { signal, cleanup } = combineAbortSignals(
    invocationSignal,
    registrationSignal
  );

  const emitAfter = (
    outcome: AfterExecuteEvent["outcome"],
    result: unknown
  ): void => {
    safeInvokeObserver(hooks.onAfterExecute, {
      toolName,
      durationMs: Math.max(0, nowMs() - startedAt),
      outcome,
      result,
    });
  };

  try {
    // 1. Pre-execution input validation
    const validation = await live.validate(rawInput);
    if (!validation.ok) {
      const payload: ValidationErrorPayload = {
        error: true,
        code: "VALIDATION_ERROR",
        message: `Invalid arguments for tool "${toolName}"`,
        issues: validation.issues,
      };
      safeInvokeObserver(hooks.onToolError, {
        category: "validation_error",
        toolName,
        message: payload.message,
        issues: validation.issues,
      });
      emitAfter("error", payload);
      return payload;
    }

    const validatedInput = validation.value;

    // 2. Local policy gate: onBeforeExecute (fail-closed)
    if (typeof hooks.onBeforeExecute === "function") {
      let decision: BeforeExecuteDecision;
      try {
        decision = await hooks.onBeforeExecute({
          toolName,
          title: live.title,
          annotations: live.annotations,
          input: validatedInput,
          signal,
        });
      } catch (err) {
        const message =
          err instanceof Error
            ? err.message
            : typeof err === "string"
              ? err
              : String(err);
        const payload: PolicyBlockedPayload = {
          blocked: true,
          reason: "policy_error",
        };
        safeInvokeObserver(hooks.onToolError, {
          category: "execution_error",
          toolName,
          message,
          error: err,
        });
        emitAfter("blocked", payload);
        return payload;
      }

      if (
        decision !== null &&
        typeof decision === "object" &&
        decision.allow === false
      ) {
        const payload: PolicyBlockedPayload = {
          blocked: true,
          reason: decision.reason ?? "blocked_by_policy",
        };
        emitAfter("blocked", payload);
        return payload;
      }
    }

    // 3. Human-in-the-loop confirmation (if enabled)
    if (Boolean(live.requireConfirm)) {
      const confirmResult = await confirmationQueue.request({
        toolName,
        toolTitle: live.title,
        input: validatedInput,
        signal,
        requireConfirm: live.requireConfirm!,
        onError: (err) => {
          safeInvokeObserver(hooks.onToolError, {
            category: "execution_error",
            toolName,
            message: err instanceof Error ? err.message : String(err),
            error: err,
          });
        },
      });

      if (!confirmResult.approved) {
        const payload: CancelledPayload = {
          cancelled: true,
          reason: confirmResult.reason,
        };
        emitAfter("cancelled", payload);
        return payload;
      }
    }

    // 4. Abort check prior to handler execution
    if (signal.aborted) {
      const payload: CancelledPayload = {
        cancelled: true,
        reason: "aborted",
      };
      emitAfter("cancelled", payload);
      return payload;
    }

    // 5. Execute latest live handler
    try {
      const output = await live.execute(validatedInput, { signal });
      emitAfter("success", output);
      return output;
    } catch (err) {
      const payload = createExecutionErrorPayload(err);
      safeInvokeObserver(hooks.onToolError, {
        category: "execution_error",
        toolName,
        message: payload.message,
        error: err,
      });
      emitAfter("error", payload);
      return payload;
    }
  } finally {
    cleanup();
  }
}
