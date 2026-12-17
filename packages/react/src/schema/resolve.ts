import type {
  JsonSchemaObject,
  StandardSchemaV1,
  StandardSchemaV1Issue,
  ToolSchemaInput,
  ValidationIssue,
  ZodLikeSchema,
} from "../types.js";
import { validateJsonSchema } from "./json-schema-validator.js";
import { canonicalStringify, normalizeJsonSchema } from "./normalize.js";
import { convertZodV3ToJsonSchema, isZodV3Schema } from "./zod-v3.js";
import { convertZodV4ToJsonSchema, isZodV4Schema } from "./zod-v4.js";

export type SchemaDirection = "input" | "output";

export type SchemaValidationResult<T = unknown> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly issues: ValidationIssue[] };

export type ResolvedSchemaValidator<T = unknown> = (
  rawInput: unknown
) => Promise<SchemaValidationResult<T>>;

export type ResolveToolSchemaResult<T = unknown> =
  | {
      readonly ok: true;
      readonly jsonSchema: JsonSchemaObject;
      readonly fingerprint: string;
      readonly validate: ResolvedSchemaValidator<T>;
    }
  | {
      readonly ok: false;
      readonly message: string;
    };

const EMPTY_OBJECT_SCHEMA: JsonSchemaObject = {
  type: "object",
  properties: {},
};

const EMPTY_OBJECT_FINGERPRINT = canonicalStringify(EMPTY_OBJECT_SCHEMA);

function isStandardSchemaV1(value: unknown): value is StandardSchemaV1 {
  if (typeof value !== "object" || value === null || !("~standard" in value)) {
    return false;
  }
  const std = (value as { "~standard"?: unknown })["~standard"];
  return (
    typeof std === "object" &&
    std !== null &&
    (std as { version?: unknown }).version === 1 &&
    typeof (std as { validate?: unknown }).validate === "function"
  );
}

function hasSafeParse(value: unknown): value is ZodLikeSchema {
  return (
    typeof value === "object" &&
    value !== null &&
    "safeParse" in value &&
    typeof (value as { safeParse?: unknown }).safeParse === "function"
  );
}

function normalizeIssuePath(
  rawPath: StandardSchemaV1Issue["path"] | ReadonlyArray<PropertyKey> | undefined
): Array<string | number> {
  if (!Array.isArray(rawPath)) {
    return [];
  }
  const result: Array<string | number> = [];
  for (const segment of rawPath) {
    const key =
      typeof segment === "object" && segment !== null && "key" in segment
        ? (segment as { key: PropertyKey }).key
        : (segment as PropertyKey);
    if (typeof key === "string" || typeof key === "number") {
      result.push(key);
    } else {
      result.push(String(key));
    }
  }
  return result;
}

function createStandardValidator<T>(
  schema: StandardSchemaV1<unknown, T>
): ResolvedSchemaValidator<T> {
  return async (rawInput: unknown): Promise<SchemaValidationResult<T>> => {
    try {
      const outcome = await schema["~standard"].validate(rawInput);
      if (outcome.issues) {
        const issues: ValidationIssue[] = outcome.issues.map((issue) => ({
          path: normalizeIssuePath(issue.path),
          message: issue.message,
        }));
        return { ok: false, issues };
      }
      return { ok: true, value: outcome.value };
    } catch (err) {
      return {
        ok: false,
        issues: [
          {
            path: [],
            message:
              err instanceof Error ? err.message : "Schema validation failed",
          },
        ],
      };
    }
  };
}

function createSafeParseValidator<T>(
  schema: ZodLikeSchema<T>
): ResolvedSchemaValidator<T> {
  return async (rawInput: unknown): Promise<SchemaValidationResult<T>> => {
    try {
      const parsed = schema.safeParse(rawInput);
      if (parsed.success) {
        return { ok: true, value: parsed.data };
      }
      const issues: ValidationIssue[] = parsed.error.issues.map((issue) => ({
        path: normalizeIssuePath(issue.path),
        message: issue.message,
      }));
      return { ok: false, issues };
    } catch (err) {
      return {
        ok: false,
        issues: [
          {
            path: [],
            message:
              err instanceof Error ? err.message : "Schema validation failed",
          },
        ],
      };
    }
  };
}

function createJsonSchemaValidator<T>(
  jsonSchema: JsonSchemaObject
): ResolvedSchemaValidator<T> {
  return async (rawInput: unknown): Promise<SchemaValidationResult<T>> => {
    const result = validateJsonSchema(jsonSchema, rawInput);
    if (!result.ok) {
      return result;
    }
    return { ok: true, value: result.value as T };
  };
}

function finalizeResolved<T>(
  rawJsonSchema: unknown,
  validator: ResolvedSchemaValidator<T>
): ResolveToolSchemaResult<T> {
  const normalized = normalizeJsonSchema(rawJsonSchema);
  if (!normalized.ok) {
    return normalized;
  }
  return {
    ok: true,
    jsonSchema: normalized.schema,
    fingerprint: canonicalStringify(normalized.schema),
    validate: validator,
  };
}

export function resolveToolSchema<T = unknown>(
  schema: ToolSchemaInput<T> | undefined,
  direction: SchemaDirection = "input"
): ResolveToolSchemaResult<T> {
  if (schema === undefined) {
    return {
      ok: true,
      jsonSchema: { type: "object", properties: {} },
      fingerprint: EMPTY_OBJECT_FINGERPRINT,
      validate: createJsonSchemaValidator<T>(EMPTY_OBJECT_SCHEMA),
    };
  }

  // Tier 1: Standard Schema v1 (with Standard JSON Schema v1 or Zod fallback)
  if (isStandardSchemaV1(schema)) {
    const std = schema["~standard"];
    const validator = createStandardValidator(
      schema as StandardSchemaV1<unknown, T>
    );

    const converter = std.jsonSchema?.[direction];
    if (typeof converter === "function") {
      try {
        const rawJsonSchema = converter({ target: "draft-2020-12" });
        return finalizeResolved(rawJsonSchema, validator);
      } catch (err) {
        return {
          ok: false,
          message: `Failed to convert Standard JSON Schema v1 (${std.vendor}): ${
            err instanceof Error ? err.message : String(err)
          }`,
        };
      }
    }

    // Tier 2: Zod v4.0-v4.1 fallback AST walker
    if (isZodV4Schema(schema)) {
      try {
        const rawJsonSchema = convertZodV4ToJsonSchema(schema, direction);
        return finalizeResolved(rawJsonSchema, validator);
      } catch (err) {
        return {
          ok: false,
          message:
            err instanceof Error ? err.message : "Failed to convert Zod v4 schema",
        };
      }
    }

    // Tier 3: Zod v3.24+ AST walker
    if (isZodV3Schema(schema)) {
      try {
        const rawJsonSchema = convertZodV3ToJsonSchema(schema, direction);
        return finalizeResolved(rawJsonSchema, validator);
      } catch (err) {
        return {
          ok: false,
          message:
            err instanceof Error ? err.message : "Failed to convert Zod v3 schema",
        };
      }
    }

    // Opaque Standard Schema v1 without ~standard.jsonSchema
    return {
      ok: false,
      message: `Unsupported Standard Schema v1 ("${std.vendor}"): schema does not expose "~standard.jsonSchema". Provide a schema library implementing Standard JSON Schema v1 (such as Zod v4.2+), Zod v3.24+, or a raw JSON Schema Draft 2020-12 object.`,
    };
  }

  // Tier 2 (without ~standard): Zod v4 AST walker
  if (isZodV4Schema(schema)) {
    if (!hasSafeParse(schema)) {
      return {
        ok: false,
        message: "Zod v4 schema is missing a safeParse validator",
      };
    }
    try {
      const rawJsonSchema = convertZodV4ToJsonSchema(schema, direction);
      return finalizeResolved(
        rawJsonSchema,
        createSafeParseValidator(schema as ZodLikeSchema<T>)
      );
    } catch (err) {
      return {
        ok: false,
        message:
          err instanceof Error ? err.message : "Failed to convert Zod v4 schema",
      };
    }
  }

  // Tier 3 (without ~standard): Zod v3 AST walker
  if (isZodV3Schema(schema)) {
    if (!hasSafeParse(schema)) {
      return {
        ok: false,
        message: "Zod v3 schema is missing a safeParse validator",
      };
    }
    try {
      const rawJsonSchema = convertZodV3ToJsonSchema(schema, direction);
      return finalizeResolved(
        rawJsonSchema,
        createSafeParseValidator(schema as ZodLikeSchema<T>)
      );
    } catch (err) {
      return {
        ok: false,
        message:
          err instanceof Error ? err.message : "Failed to convert Zod v3 schema",
      };
    }
  }

  // Tier 4: Raw JSON Schema Draft 2020-12 pass-through
  const normalized = normalizeJsonSchema(schema);
  if (!normalized.ok) {
    return normalized;
  }

  return {
    ok: true,
    jsonSchema: normalized.schema,
    fingerprint: canonicalStringify(normalized.schema),
    validate: createJsonSchemaValidator<T>(normalized.schema),
  };
}
