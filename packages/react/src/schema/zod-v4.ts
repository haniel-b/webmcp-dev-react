import type { JsonSchemaObject } from "../types.js";

interface ZodV4CheckDef {
  check?: string;
  minimum?: number;
  maximum?: number;
  length?: number;
  value?: number;
  inclusive?: boolean;
  pattern?: RegExp;
  format?: string;
}

interface ZodV4Check {
  _zod?: { def?: ZodV4CheckDef };
}

interface ZodV4Def {
  type?: string;
  description?: string;
  format?: string;
  shape?: Record<string, unknown>;
  catchall?: unknown;
  checks?: ReadonlyArray<ZodV4Check>;
  element?: unknown;
  entries?: Record<string, unknown>;
  values?: ReadonlyArray<unknown>;
  innerType?: unknown;
  defaultValue?: unknown;
  options?: ReadonlyArray<unknown>;
  valueType?: unknown;
  items?: ReadonlyArray<unknown>;
  rest?: unknown;
  in?: unknown;
  out?: unknown;
}

interface ZodV4SchemaLike {
  _zod: { def: ZodV4Def };
  description?: string;
}

export function isZodV4Schema(value: unknown): value is ZodV4SchemaLike {
  if (typeof value !== "object" || value === null || !("_zod" in value)) {
    return false;
  }
  const zodInternal = (value as { _zod?: { def?: { type?: unknown } } })._zod;
  return typeof zodInternal?.def?.type === "string";
}

function getDescription(schema: ZodV4SchemaLike): string | undefined {
  if (typeof schema.description === "string") {
    return schema.description;
  }
  if (typeof schema._zod.def.description === "string") {
    return schema._zod.def.description;
  }
  return undefined;
}

function isZodV4OptionalField(field: unknown): boolean {
  if (!isZodV4Schema(field)) {
    return false;
  }
  const type = field._zod.def.type;
  if (type === "optional" || type === "default" || type === "prefault") {
    return true;
  }
  if (
    (type === "readonly" || type === "catch" || type === "nullable") &&
    field._zod.def.innerType !== undefined
  ) {
    return isZodV4OptionalField(field._zod.def.innerType);
  }
  if (type === "pipe" && field._zod.def.in !== undefined) {
    return isZodV4OptionalField(field._zod.def.in);
  }
  return false;
}

function extractEnumValues(entries: Record<string, unknown>): Array<string | number> {
  const seen = new Set<string | number>();
  const values: Array<string | number> = [];
  for (const key of Object.keys(entries)) {
    const val = entries[key];
    if (typeof val === "string" && typeof entries[val] === "number") {
      continue;
    }
    if ((typeof val === "string" || typeof val === "number") && !seen.has(val)) {
      seen.add(val);
      values.push(val);
    }
  }
  return values;
}

function convertNode(
  schema: unknown,
  direction: "input" | "output",
  visited: Set<object>
): JsonSchemaObject {
  if (!isZodV4Schema(schema)) {
    throw new Error("Encountered non-Zod v4 node during schema conversion");
  }
  if (visited.has(schema)) {
    throw new Error("Circular Zod v4 schema references are not supported");
  }

  visited.add(schema);
  try {
    const def = schema._zod.def;
    let result: JsonSchemaObject;

    switch (def.type) {
      case "object": {
        const shape = def.shape ?? {};
        const properties: Record<string, JsonSchemaObject> = {};
        const required: string[] = [];

        for (const [key, fieldSchema] of Object.entries(shape)) {
          properties[key] = convertNode(fieldSchema, direction, visited);
          if (!isZodV4OptionalField(fieldSchema)) {
            required.push(key);
          }
        }

        result = {
          type: "object",
          properties,
        };
        if (required.length > 0) {
          result.required = required;
        }
        if (isZodV4Schema(def.catchall) && def.catchall._zod.def.type === "never") {
          result.additionalProperties = false;
        }
        break;
      }

      case "string": {
        result = { type: "string" };
        if (typeof def.format === "string") {
          result.format = def.format === "url" ? "uri" : def.format;
        }
        for (const check of def.checks ?? []) {
          const cdef = check._zod?.def;
          if (!cdef) {
            continue;
          }
          switch (cdef.check) {
            case "min_length":
              if (typeof cdef.minimum === "number") {
                result.minLength = cdef.minimum;
              }
              break;
            case "max_length":
              if (typeof cdef.maximum === "number") {
                result.maxLength = cdef.maximum;
              }
              break;
            case "length_equals":
              if (typeof cdef.length === "number") {
                result.minLength = cdef.length;
                result.maxLength = cdef.length;
              }
              break;
            case "string_format":
              if (cdef.pattern instanceof RegExp) {
                result.pattern = cdef.pattern.source;
              }
              if (typeof cdef.format === "string" && cdef.format !== "regex") {
                result.format = cdef.format === "url" ? "uri" : cdef.format;
              }
              break;
            default:
              break;
          }
        }
        break;
      }

      case "number":
      case "int": {
        result = {
          type:
            def.type === "int" || def.format === "safeint"
              ? "integer"
              : "number",
        };
        for (const check of def.checks ?? []) {
          const cdef = check._zod?.def;
          if (!cdef) {
            continue;
          }
          switch (cdef.check) {
            case "number_format":
              if (cdef.format === "safeint" || cdef.format === "int32") {
                result.type = "integer";
              }
              break;
            case "greater_than":
              if (typeof cdef.value === "number") {
                if (cdef.inclusive === false) {
                  result.exclusiveMinimum = cdef.value;
                } else {
                  result.minimum = cdef.value;
                }
              }
              break;
            case "less_than":
              if (typeof cdef.value === "number") {
                if (cdef.inclusive === false) {
                  result.exclusiveMaximum = cdef.value;
                } else {
                  result.maximum = cdef.value;
                }
              }
              break;
            case "multiple_of":
              if (typeof cdef.value === "number") {
                result.multipleOf = cdef.value;
              }
              break;
            default:
              break;
          }
        }
        break;
      }

      case "boolean":
        result = { type: "boolean" };
        break;

      case "null":
        result = { type: "null" };
        break;

      case "array": {
        result = {
          type: "array",
          items: convertNode(def.element, direction, visited),
        };
        for (const check of def.checks ?? []) {
          const cdef = check._zod?.def;
          if (!cdef) {
            continue;
          }
          if (cdef.check === "min_length" && typeof cdef.minimum === "number") {
            result.minItems = cdef.minimum;
          } else if (
            cdef.check === "max_length" &&
            typeof cdef.maximum === "number"
          ) {
            result.maxItems = cdef.maximum;
          } else if (
            cdef.check === "length_equals" &&
            typeof cdef.length === "number"
          ) {
            result.minItems = cdef.length;
            result.maxItems = cdef.length;
          }
        }
        break;
      }

      case "enum": {
        const values = extractEnumValues(def.entries ?? {});
        result = { enum: values };
        if (values.length > 0 && values.every((v) => typeof v === "string")) {
          result.type = "string";
        } else if (
          values.length > 0 &&
          values.every((v) => typeof v === "number")
        ) {
          result.type = "number";
        }
        break;
      }

      case "literal": {
        const vals = def.values ?? [];
        if (vals.length === 1) {
          result = { const: vals[0] };
        } else {
          result = { enum: [...vals] };
        }
        break;
      }

      case "optional":
        result = convertNode(def.innerType, direction, visited);
        break;

      case "nullable":
        result = {
          anyOf: [
            convertNode(def.innerType, direction, visited),
            { type: "null" },
          ],
        };
        break;

      case "default":
      case "prefault": {
        result = convertNode(def.innerType, direction, visited);
        if (def.defaultValue !== undefined) {
          result.default = def.defaultValue;
        }
        break;
      }

      case "union":
        result = {
          anyOf: (def.options ?? []).map((opt) =>
            convertNode(opt, direction, visited)
          ),
        };
        break;

      case "record":
        result = {
          type: "object",
          additionalProperties: convertNode(def.valueType, direction, visited),
        };
        break;

      case "tuple": {
        const items = (def.items ?? []).map((item) =>
          convertNode(item, direction, visited)
        );
        result = {
          type: "array",
          prefixItems: items,
          minItems: items.length,
        };
        if (def.rest !== undefined && def.rest !== null) {
          result.items = convertNode(def.rest, direction, visited);
        } else {
          result.maxItems = items.length;
        }
        break;
      }

      case "readonly":
        result = {
          ...convertNode(def.innerType, direction, visited),
          readOnly: true,
        };
        break;

      case "catch":
        result = convertNode(def.innerType, direction, visited);
        break;

      case "pipe":
        result = convertNode(
          direction === "output" ? def.out : def.in,
          direction,
          visited
        );
        break;

      case "any":
      case "unknown":
        result = {};
        break;

      default:
        throw new Error(
          `Unsupported Zod v4 type "${String(def.type)}". Upgrade to Zod v4.2+ or pass a raw JSON Schema Draft 2020-12 object.`
        );
    }

    const desc = getDescription(schema);
    if (desc !== undefined && result.description === undefined) {
      result.description = desc;
    }

    return result;
  } finally {
    visited.delete(schema);
  }
}

export function convertZodV4ToJsonSchema(
  schema: unknown,
  direction: "input" | "output" = "input"
): JsonSchemaObject {
  return convertNode(schema, direction, new Set<object>());
}
