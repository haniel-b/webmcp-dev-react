import type { ReactNode } from "react";

export type WebMCPRuntimeKind =
  | "document-model-context"
  | "window-tool-manager"
  | "legacy-navigator"
  | "unsupported";

export interface WebMCPToolAnnotations {
  readOnlyHint?: boolean;
  consequentialHint?: boolean;
  untrustedContentHint?: boolean;
  debugging?: boolean;
}

export type JsonSchemaObject = Record<string, unknown>;

export interface StandardSchemaV1PathSegment {
  readonly key: PropertyKey;
}

export interface StandardSchemaV1Issue {
  readonly message: string;
  readonly path?: ReadonlyArray<PropertyKey | StandardSchemaV1PathSegment> | undefined;
}

export type StandardSchemaV1Result<Output> =
  | { readonly value: Output; readonly issues?: undefined }
  | { readonly issues: ReadonlyArray<StandardSchemaV1Issue> };

export interface StandardJSONSchemaV1Options {
  readonly target: "draft-2020-12" | "draft-07" | "openapi-3.0" | (string & {});
  readonly libraryOptions?: Record<string, unknown>;
}

export interface StandardJSONSchemaV1Converter {
  readonly input: (options: StandardJSONSchemaV1Options) => JsonSchemaObject;
  readonly output: (options: StandardJSONSchemaV1Options) => JsonSchemaObject;
}

export interface StandardSchemaV1Props<Input = unknown, Output = Input> {
  readonly version: 1;
  readonly vendor: string;
  readonly validate: (
    value: unknown
  ) => StandardSchemaV1Result<Output> | Promise<StandardSchemaV1Result<Output>>;
  readonly jsonSchema?: StandardJSONSchemaV1Converter;
  readonly types?: {
    readonly input: Input;
    readonly output: Output;
  };
}

export interface StandardSchemaV1<Input = unknown, Output = Input> {
  readonly "~standard": StandardSchemaV1Props<Input, Output>;
}

export interface ZodLikeIssue {
  readonly path: ReadonlyArray<PropertyKey>;
  readonly message: string;
}

export type ZodLikeSafeParseResult<T> =
  | { readonly success: true; readonly data: T }
  | { readonly success: false; readonly error: { readonly issues: ReadonlyArray<ZodLikeIssue> } };

export interface ZodLikeSchema<T = unknown> {
  readonly safeParse: (input: unknown) => ZodLikeSafeParseResult<T>;
  readonly _def?: Record<string, unknown>;
  readonly _zod?: { readonly def?: Record<string, unknown> };
}

export type ToolSchemaInput<T = unknown> =
  | JsonSchemaObject
  | StandardSchemaV1<unknown, T>
  | ZodLikeSchema<T>;

export interface ToolExecuteContext {
  signal: AbortSignal;
}

export interface ConfirmRenderProps {
  toolName: string;
  toolTitle?: string;
  title: string;
  description: string;
  input: unknown;
  confirmLabel: string;
  cancelLabel: string;
  signal: AbortSignal;
  onConfirm: () => void;
  onCancel: () => void;
}

export interface ConfirmHandlerContext {
  toolName: string;
  toolTitle?: string;
  title: string;
  description: string;
  input: unknown;
  signal: AbortSignal;
}

export type ConfirmCallback = (
  context: ConfirmHandlerContext
) => boolean | Promise<boolean>;

export interface ConfirmOptions {
  title?: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  timeoutMs?: number;
  onConfirm?: ConfirmCallback;
  render?: (props: ConfirmRenderProps) => ReactNode;
}

export type RequireConfirmOption = boolean | ConfirmOptions | ConfirmCallback;

export type BeforeExecuteDecision =
  | void
  | undefined
  | { allow: true }
  | { allow: false; reason?: string };

export interface BeforeExecuteEvent {
  toolName: string;
  title?: string;
  annotations?: WebMCPToolAnnotations;
  input: unknown;
  signal: AbortSignal;
}

export type ExecutionOutcome = "success" | "blocked" | "cancelled" | "error";

export interface AfterExecuteEvent {
  toolName: string;
  durationMs: number;
  outcome: ExecutionOutcome;
  result: unknown;
}

export type ToolErrorCategory =
  | "schema_invalid"
  | "duplicate_registration"
  | "validation_error"
  | "execution_error";

export interface ValidationIssue {
  path: Array<string | number>;
  message: string;
}

export interface ToolErrorEvent {
  category: ToolErrorCategory;
  toolName: string;
  message: string;
  issues?: ValidationIssue[];
  error?: unknown;
}

export interface RegistrationChangeEvent {
  action: "registered" | "unregistered";
  toolName: string;
  activeTools: readonly string[];
}

export interface WebMCPConfig {
  onBeforeExecute?: (
    event: BeforeExecuteEvent
  ) => BeforeExecuteDecision | Promise<BeforeExecuteDecision>;
  onAfterExecute?: (event: AfterExecuteEvent) => void | Promise<void>;
  onToolError?: (event: ToolErrorEvent) => void | Promise<void>;
  onRegistrationChange?: (
    event: RegistrationChangeEvent
  ) => void | Promise<void>;
}

export type WebMCPConfigDispose = () => void;

export interface WebMCPProviderProps {
  children: ReactNode;
  allowLegacyNavigatorFallback?: boolean;
  renderConfirm?: (props: ConfirmRenderProps) => ReactNode;
  onBeforeExecute?: (
    event: BeforeExecuteEvent
  ) => BeforeExecuteDecision | Promise<BeforeExecuteDecision>;
  onAfterExecute?: (event: AfterExecuteEvent) => void | Promise<void>;
  onToolError?: (event: ToolErrorEvent) => void | Promise<void>;
  onRegistrationChange?: (
    event: RegistrationChangeEvent
  ) => void | Promise<void>;
}

export interface UseWebMCPToolOptions<
  TInput = Record<string, unknown>,
  TOutput = unknown,
> {
  name: string;
  title?: string;
  description: string;
  inputSchema?: ToolSchemaInput<TInput>;
  outputSchema?: ToolSchemaInput<unknown>;
  annotations?: WebMCPToolAnnotations;
  enabled?: boolean;
  pending?: boolean;
  requireConfirm?: RequireConfirmOption;
  execute: (
    input: TInput,
    context: ToolExecuteContext
  ) => TOutput | Promise<TOutput>;
}

export interface UseWebMCPToolResult {
  isRegistered: boolean;
  isSupported: boolean;
  error: ToolErrorEvent | null;
}

export interface WebMCPContextValue {
  isSupported: boolean;
  runtime: WebMCPRuntimeKind;
  activeTools: readonly string[];
}

export interface ValidationErrorPayload {
  error: true;
  code: "VALIDATION_ERROR";
  message: string;
  issues: ValidationIssue[];
}

export interface PolicyBlockedPayload {
  blocked: true;
  reason: string;
}

export type CancelReason = "user_declined" | "timeout" | "aborted";

export interface CancelledPayload {
  cancelled: true;
  reason: CancelReason;
}

export interface ExecutionErrorPayload {
  error: true;
  code: "EXECUTION_ERROR";
  message: string;
  stack?: string;
}

export type WebMCPToolErrorPayload =
  | ValidationErrorPayload
  | PolicyBlockedPayload
  | CancelledPayload
  | ExecutionErrorPayload;

export interface WebMCPBrowserExecuteContext {
  readonly signal: AbortSignal;
}

export interface WebMCPBrowserToolDescriptor {
  name: string;
  title?: string;
  description: string;
  inputSchema: JsonSchemaObject;
  outputSchema?: JsonSchemaObject;
  annotations?: WebMCPToolAnnotations;
  execute: (
    input: unknown,
    context?: WebMCPBrowserExecuteContext
  ) => unknown | Promise<unknown>;
}

export interface WebMCPRegisterToolOptions {
  signal?: AbortSignal;
}

export interface WebMCPModelContext {
  registerTool: (
    tool: WebMCPBrowserToolDescriptor,
    options?: WebMCPRegisterToolOptions
  ) => Promise<undefined> | Promise<void> | void;
  waitForToolsUntil?: (promise: Promise<unknown>) => Promise<unknown> | void;
}

export interface WebMCPToolManagerNaturalLanguageProperties {
  title?: string;
  description: string;
  inputSchema: JsonSchemaObject;
  outputSchema?: JsonSchemaObject;
  annotations?: WebMCPToolAnnotations;
}

export interface WebMCPToolManagerToolDescriptor {
  name: string;
  naturalLanguageProperties: WebMCPToolManagerNaturalLanguageProperties;
  execute: (
    input: unknown,
    context?: WebMCPBrowserExecuteContext
  ) => unknown | Promise<unknown>;
}

export interface WebMCPToolManagerRegisterOptions {
  exposedTo?: string[];
  signal?: AbortSignal;
}

export interface WebMCPToolManager {
  registerTool: (
    tool: WebMCPToolManagerToolDescriptor,
    options?: WebMCPToolManagerRegisterOptions
  ) => Promise<undefined> | Promise<void> | void;
  waitForToolsUntil?: (promise: Promise<unknown>) => Promise<unknown> | void;
}

declare global {
  interface Document {
    modelContext?: WebMCPModelContext;
  }

  interface Window {
    toolManager?: WebMCPToolManager;
  }

  interface Navigator {
    modelContext?: WebMCPModelContext;
  }
}
