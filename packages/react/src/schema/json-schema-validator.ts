import type { JsonSchemaObject, ValidationIssue } from "../types.js";
import { isPlainObject } from "./normalize.js";

export type JsonSchemaValidationResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly issues: ValidationIssue[] };

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) {
    return true;
  }
  if (typeof a !== typeof b || a === null || b === null) {
    return false;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) {
        return false;
      }
    }
    return true;
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) {
      return false;
    }
    for (const key of keysA) {
      if (!Object.prototype.hasOwnProperty.call(b, key)) {
        return false;
      }
      if (!deepEqual(a[key], b[key])) {
        return false;
      }
    }
    return true;
  }
  return false;
}

function matchesSingleType(value: unknown, expectedType: string): boolean {
  switch (expectedType) {
    case "null":
      return value === null;
    case "boolean":
      return typeof value === "boolean";
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "array":
      return Array.isArray(value);
    case "object":
      return isPlainObject(value);
    default:
      return true;
  }
}

function validateAgainstNode(
  schema: unknown,
  value: unknown,
  path: Array<string | number>,
  issues: ValidationIssue[]
): void {
  if (typeof schema === "boolean") {
    if (!schema) {
      issues.push({
        path: [...path],
        message: "Value is disallowed by boolean schema false",
      });
    }
    return;
  }

  if (!isPlainObject(schema)) {
    return;
  }

  // type
  if (typeof schema.type === "string") {
    if (!matchesSingleType(value, schema.type)) {
      issues.push({
        path: [...path],
        message: `Expected type "${schema.type}"`,
      });
      return;
    }
  } else if (Array.isArray(schema.type)) {
    const allowed = schema.type.filter(
      (entry): entry is string => typeof entry === "string"
    );
    if (allowed.length > 0 && !allowed.some((t) => matchesSingleType(value, t))) {
      issues.push({
        path: [...path],
        message: `Expected type to be one of: ${allowed.join(", ")}`,
      });
      return;
    }
  }

  // const
  if ("const" in schema) {
    if (!deepEqual(value, schema.const)) {
      issues.push({
        path: [...path],
        message: `Expected constant value ${JSON.stringify(schema.const)}`,
      });
    }
  }

  // enum
  if (Array.isArray(schema.enum)) {
    const matched = schema.enum.some((candidate) => deepEqual(value, candidate));
    if (!matched) {
      issues.push({
        path: [...path],
        message: `Expected value to be one of ${JSON.stringify(schema.enum)}`,
      });
    }
  }

  // string constraints
  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) {
      issues.push({
        path: [...path],
        message: `String length must be >= ${schema.minLength}`,
      });
    }
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) {
      issues.push({
        path: [...path],
        message: `String length must be <= ${schema.maxLength}`,
      });
    }
    if (typeof schema.pattern === "string") {
      let regex: RegExp | null = null;
      try {
        regex = new RegExp(schema.pattern);
      } catch {
        issues.push({
          path: [...path],
          message: `Invalid schema pattern "${schema.pattern}"`,
        });
      }
      if (regex !== null && !regex.test(value)) {
        issues.push({
          path: [...path],
          message: `String does not match pattern "${schema.pattern}"`,
        });
      }
    }
  }

  // number constraints
  if (typeof value === "number" && Number.isFinite(value)) {
    if (typeof schema.minimum === "number" && value < schema.minimum) {
      issues.push({
        path: [...path],
        message: `Number must be >= ${schema.minimum}`,
      });
    }
    if (typeof schema.maximum === "number" && value > schema.maximum) {
      issues.push({
        path: [...path],
        message: `Number must be <= ${schema.maximum}`,
      });
    }
    if (
      typeof schema.exclusiveMinimum === "number" &&
      value <= schema.exclusiveMinimum
    ) {
      issues.push({
        path: [...path],
        message: `Number must be > ${schema.exclusiveMinimum}`,
      });
    }
    if (
      typeof schema.exclusiveMaximum === "number" &&
      value >= schema.exclusiveMaximum
    ) {
      issues.push({
        path: [...path],
        message: `Number must be < ${schema.exclusiveMaximum}`,
      });
    }
  }

  // array constraints
  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) {
      issues.push({
        path: [...path],
        message: `Array must contain at least ${schema.minItems} items`,
      });
    }
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
      issues.push({
        path: [...path],
        message: `Array must contain at most ${schema.maxItems} items`,
      });
    }

    const prefixItems = Array.isArray(schema.prefixItems)
      ? schema.prefixItems
      : [];

    for (let i = 0; i < prefixItems.length && i < value.length; i += 1) {
      validateAgainstNode(prefixItems[i], value[i], [...path, i], issues);
    }

    if ("items" in schema && schema.items !== undefined) {
      const startIndex = prefixItems.length;
      for (let i = startIndex; i < value.length; i += 1) {
        validateAgainstNode(schema.items, value[i], [...path, i], issues);
      }
    }
  }

  // object constraints
  if (isPlainObject(value)) {
    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (
          typeof reqKey === "string" &&
          (!Object.prototype.hasOwnProperty.call(value, reqKey) ||
            value[reqKey] === undefined)
        ) {
          issues.push({
            path: [...path, reqKey],
            message: `Missing required property "${reqKey}"`,
          });
        }
      }
    }

    const properties = isPlainObject(schema.properties)
      ? schema.properties
      : undefined;

    if (properties) {
      for (const [propKey, propSchema] of Object.entries(properties)) {
        if (
          Object.prototype.hasOwnProperty.call(value, propKey) &&
          value[propKey] !== undefined
        ) {
          validateAgainstNode(
            propSchema,
            value[propKey],
            [...path, propKey],
            issues
          );
        }
      }
    }

    if (
      "additionalProperties" in schema &&
      schema.additionalProperties !== undefined &&
      schema.additionalProperties !== true
    ) {
      const knownKeys = new Set(properties ? Object.keys(properties) : []);
      for (const key of Object.keys(value)) {
        if (knownKeys.has(key) || value[key] === undefined) {
          continue;
        }
        if (schema.additionalProperties === false) {
          issues.push({
            path: [...path, key],
            message: `Unexpected additional property "${key}"`,
          });
        } else {
          validateAgainstNode(
            schema.additionalProperties,
            value[key],
            [...path, key],
            issues
          );
        }
      }
    }
  }

  // composition keywords: allOf, anyOf, oneOf, not
  if (Array.isArray(schema.allOf)) {
    for (const subSchema of schema.allOf) {
      validateAgainstNode(subSchema, value, path, issues);
    }
  }

  if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) {
    let matched = false;
    for (const subSchema of schema.anyOf) {
      const branchIssues: ValidationIssue[] = [];
      validateAgainstNode(subSchema, value, path, branchIssues);
      if (branchIssues.length === 0) {
        matched = true;
        break;
      }
    }
    if (!matched) {
      issues.push({
        path: [...path],
        message: "Value does not match any allowed schema in anyOf",
      });
    }
  }

  if (Array.isArray(schema.oneOf) && schema.oneOf.length > 0) {
    let matchCount = 0;
    for (const subSchema of schema.oneOf) {
      const branchIssues: ValidationIssue[] = [];
      validateAgainstNode(subSchema, value, path, branchIssues);
      if (branchIssues.length === 0) {
        matchCount += 1;
      }
    }
    if (matchCount !== 1) {
      issues.push({
        path: [...path],
        message:
          matchCount === 0
            ? "Value does not match any schema in oneOf"
            : `Value matched ${matchCount} schemas in oneOf (expected exactly 1)`,
      });
    }
  }

  if ("not" in schema && schema.not !== undefined) {
    const notIssues: ValidationIssue[] = [];
    validateAgainstNode(schema.not, value, path, notIssues);
    if (notIssues.length === 0) {
      issues.push({
        path: [...path],
        message: "Value must not match schema in not",
      });
    }
  }
}

export function validateJsonSchema(
  schema: JsonSchemaObject,
  value: unknown
): JsonSchemaValidationResult {
  const issues: ValidationIssue[] = [];
  validateAgainstNode(schema, value, [], issues);
  if (issues.length > 0) {
    return { ok: false, issues };
  }
  return { ok: true, value };
}
