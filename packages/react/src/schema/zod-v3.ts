import type { JsonSchemaObject } from "../types.js";

interface ZodV3Def {
  typeName?: string;
  description?: string;
  shape?: (() => Record<string, unknown>) | Record<string, unknown>;
  unknownKeys?: string;
  checks?: ReadonlyArray<Record<string, unknown>>;
  type?: unknown;
  minLength?: { value: number } | null;
  maxLength?: { value: number } | null;
  exactLength?: { value: number } | null;
  values?: ReadonlyArray<unknown> | Record<string, unknown>;
  value?: unknown;
  innerType?: unknown;
  defaultValue?: (() => unknown) | unknown;
  options?: ReadonlyArray<unknown>;
  optionsMap?: Map<unknown, unknown>;
  valueType?: unknown;
  items?: ReadonlyArray<unknown>;
  rest?: unknown;
  schema?: unknown;
  in?: unknown;
  out?: unknown;
}

interface ZodV3SchemaLike {
  _def: ZodV3Def;
  description?: string;
}

export function isZodV3Schema(value: unknown): value is ZodV3SchemaLike {
  if (typeof value !== "object" || value === null || !("_def" in value)) {
    return false;
  }
  const def = (value as { _def?: unknown })._def;
  return (
    typeof def === "object" &&
    def !== null &&
    typeof (def as { typeName?: unknown }).typeName === "string"
  );
}

function getDescription(schema: ZodV3SchemaLike): string | undefined {
  if (typeof schema.description === "string") {
    return schema.description;
  }
  if (typeof schema._def.description === "string") {
    return schema._def.description;
  }
  return undefined;
}

function isZodV3OptionalField(field: unknown): boolean {
  if (!isZodV3Schema(field)) {
    return false;
  }
  const typeName = field._def.typeName;
  if (typeName === "ZodOptional" || typeName === "ZodDefault") {
    return true;
  }
  if (
    (typeName === "ZodReadonly" ||
      typeName === "ZodCatch" ||
      typeName === "ZodNullable") &&
    field._def.innerType !== undefined
  ) {
    return isZodV3OptionalField(field._def.innerType);
  }
  if (typeName === "ZodBranded" && field._def.type !== undefined) {
    return isZodV3OptionalField(field._def.type);
  }
  if (typeName === "ZodEffects" && field._def.schema !== undefined) {
    return isZodV3OptionalField(field._def.schema);
  }
  if (typeName === "ZodPipeline" && field._def.in !== undefined) {
    return isZodV3OptionalField(field._def.in);
  }
  return false;
}

function extractNativeEnumValues(
  enumObj: Record<string, unknown>
): Array<string | number> {
  const values: Array<string | number> = [];
  for (const key of Object.keys(enumObj)) {
    const val = enumObj[key];
    // Skip TypeScript numeric enum reverse mappings (enumObj[enumObj[k]] === k)
    if (typeof val === "string" && typeof enumObj[val] === "number") {
      continue;
    }
    if (typeof val === "string" || typeof val === "number") {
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
  if (!isZodV3Schema(schema)) {
    throw new Error("Encountered non-Zod v3 node during schema conversion");
  }
  if (visited.has(schema)) {
    throw new Error("Circular Zod v3 schema references are not supported");
  }

  visited.add(schema);
  try {
    const def = schema._def;
    const typeName = def.typeName;
    let result: JsonSchemaObject;

    switch (typeName) {
      case "ZodObject": {
        const rawShape =
          typeof def.shape === "function" ? def.shape() : (def.shape ?? {});
        const properties: Record<string, JsonSchemaObject> = {};
        const required: string[] = [];

        for (const [key, fieldSchema] of Object.entries(rawShape)) {
          properties[key] = convertNode(fieldSchema, direction, visited);
          if (!isZodV3OptionalField(fieldSchema)) {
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
        if (def.unknownKeys === "strict") {
          result.additionalProperties = false;
        }
        break;
      }

      case "ZodString": {
        result = { type: "string" };
        for (const check of def.checks ?? []) {
          switch (check.kind) {
            case "min":
              if (typeof check.value === "number") {
                result.minLength = check.value;
              }
              break;
            case "max":
              if (typeof check.value === "number") {
                result.maxLength = check.value;
              }
              break;
            case "length":
              if (typeof check.value === "number") {
                result.minLength = check.value;
                result.maxLength = check.value;
              }
              break;
            case "regex":
              if (check.regex instanceof RegExp) {
                result.pattern = check.regex.source;
              }
              break;
            case "email":
              result.format = "email";
              break;
            case "url":
              result.format = "uri";
              break;
            case "uuid":
              result.format = "uuid";
              break;
            case "datetime":
              result.format = "date-time";
              break;
            case "ip":
              result.format = check.version === "v6" ? "ipv6" : "ipv4";
              break;
            default:
              break;
          }
        }
        break;
      }

      case "ZodNumber": {
        result = { type: "number" };
        for (const check of def.checks ?? []) {
          switch (check.kind) {
            case "int":
              result.type = "integer";
              break;
            case "min":
              if (typeof check.value === "number") {
                if (check.inclusive === false) {
                  result.exclusiveMinimum = check.value;
                } else {
                  result.minimum = check.value;
                }
              }
              break;
            case "max":
              if (typeof check.value === "number") {
                if (check.inclusive === false) {
                  result.exclusiveMaximum = check.value;
                } else {
                  result.maximum = check.value;
                }
              }
              break;
            case "multipleOf":
              if (typeof check.value === "number") {
                result.multipleOf = check.value;
              }
              break;
            default:
              break;
          }
        }
        break;
      }

      case "ZodBoolean":
        result = { type: "boolean" };
        break;

      case "ZodNull":
        result = { type: "null" };
        break;

      case "ZodArray": {
        result = {
          type: "array",
          items: convertNode(def.type, direction, visited),
        };
        if (def.exactLength && typeof def.exactLength.value === "number") {
          result.minItems = def.exactLength.value;
          result.maxItems = def.exactLength.value;
        } else {
          if (def.minLength && typeof def.minLength.value === "number") {
            result.minItems = def.minLength.value;
          }
          if (def.maxLength && typeof def.maxLength.value === "number") {
            result.maxItems = def.maxLength.value;
          }
        }
        break;
      }

      case "ZodEnum": {
        const enumValues = Array.isArray(def.values) ? [...def.values] : [];
        result = {
          type: "string",
          enum: enumValues,
        };
        break;
      }

      case "ZodNativeEnum": {
        const enumObj: Record<string, unknown> =
          def.values !== null &&
          typeof def.values === "object" &&
          !Array.isArray(def.values)
            ? (def.values as Record<string, unknown>)
            : {};
        const values = extractNativeEnumValues(enumObj);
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

      case "ZodLiteral":
        result = { const: def.value };
        break;

      case "ZodOptional":
        result = convertNode(def.innerType, direction, visited);
        break;

      case "ZodNullable":
        result = {
          anyOf: [
            convertNode(def.innerType, direction, visited),
            { type: "null" },
          ],
        };
        break;

      case "ZodDefault": {
        result = convertNode(def.innerType, direction, visited);
        try {
          const defaultVal =
            typeof def.defaultValue === "function"
              ? (def.defaultValue as () => unknown)()
              : def.defaultValue;
          if (defaultVal !== undefined) {
            result.default = defaultVal;
          }
        } catch {
          // Omit non-evaluable default functions
        }
        break;
      }

      case "ZodUnion":
        result = {
          anyOf: (def.options ?? []).map((opt) =>
            convertNode(opt, direction, visited)
          ),
        };
        break;

      case "ZodDiscriminatedUnion": {
        const opts = Array.isArray(def.options)
          ? def.options
          : def.optionsMap instanceof Map
            ? Array.from(def.optionsMap.values())
            : [];
        result = {
          anyOf: opts.map((opt) => convertNode(opt, direction, visited)),
        };
        break;
      }

      case "ZodRecord":
        result = {
          type: "object",
          additionalProperties: convertNode(def.valueType, direction, visited),
        };
        break;

      case "ZodTuple": {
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

      case "ZodEffects":
        result = convertNode(def.schema, direction, visited);
        break;

      case "ZodReadonly":
        result = {
          ...convertNode(def.innerType, direction, visited),
          readOnly: true,
        };
        break;

      case "ZodBranded":
        result = convertNode(def.type, direction, visited);
        break;

      case "ZodCatch":
        result = convertNode(def.innerType, direction, visited);
        break;

      case "ZodPipeline":
        result = convertNode(
          direction === "output" ? def.out : def.in,
          direction,
          visited
        );
        break;

      case "ZodAny":
      case "ZodUnknown":
        result = {};
        break;

      default:
        throw new Error(
          `Unsupported Zod v3 type "${String(typeName)}". Pass a raw JSON Schema Draft 2020-12 object for unsupported Zod types.`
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

export function convertZodV3ToJsonSchema(
  schema: unknown,
  direction: "input" | "output" = "input"
): JsonSchemaObject {
  return convertNode(schema, direction, new Set<object>());
}
