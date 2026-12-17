import type { JsonSchemaObject } from "../types.js";

export type NormalizeSchemaResult =
  | { readonly ok: true; readonly schema: JsonSchemaObject }
  | { readonly ok: false; readonly message: string };

type NormalizeNodeResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly message: string };

export function isPlainObject(
  value: unknown
): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function normalizeNode(
  node: unknown,
  ancestors: Set<object>,
  path: string
): NormalizeNodeResult {
  if (
    node === null ||
    typeof node === "string" ||
    typeof node === "boolean"
  ) {
    return { ok: true, value: node };
  }

  if (typeof node === "number") {
    if (!Number.isFinite(node)) {
      return {
        ok: false,
        message: `Schema contains non-finite number (${String(node)}) at ${path}`,
      };
    }
    return { ok: true, value: node };
  }

  if (
    typeof node === "function" ||
    typeof node === "symbol" ||
    typeof node === "bigint" ||
    typeof node === "undefined"
  ) {
    return {
      ok: false,
      message: `Schema contains non-serializable ${typeof node} value at ${path}`,
    };
  }

  if (Array.isArray(node)) {
    if (ancestors.has(node)) {
      return {
        ok: false,
        message: `Schema contains circular reference at ${path}`,
      };
    }
    ancestors.add(node);
    const result: unknown[] = [];
    for (let i = 0; i < node.length; i += 1) {
      const normalizedItem = normalizeNode(node[i], ancestors, `${path}[${i}]`);
      if (!normalizedItem.ok) {
        ancestors.delete(node);
        return normalizedItem;
      }
      result.push(normalizedItem.value);
    }
    ancestors.delete(node);
    return { ok: true, value: result };
  }

  if (isPlainObject(node)) {
    if (ancestors.has(node)) {
      return {
        ok: false,
        message: `Schema contains circular reference at ${path}`,
      };
    }
    ancestors.add(node);
    const result: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(node)) {
      if (val === undefined) {
        continue;
      }
      const childPath = path === "$" ? `$.${key}` : `${path}.${key}`;
      const normalizedVal = normalizeNode(val, ancestors, childPath);
      if (!normalizedVal.ok) {
        ancestors.delete(node);
        return normalizedVal;
      }
      result[key] = normalizedVal.value;
    }
    ancestors.delete(node);
    return { ok: true, value: result };
  }

  const tag = Object.prototype.toString.call(node);
  return {
    ok: false,
    message: `Schema contains non-plain object (${tag}) at ${path}`,
  };
}

export function normalizeJsonSchema(value: unknown): NormalizeSchemaResult {
  if (!isPlainObject(value)) {
    return {
      ok: false,
      message: "Schema root must be a plain JSON-serializable object",
    };
  }

  const normalized = normalizeNode(value, new Set<object>(), "$");
  if (!normalized.ok) {
    return normalized;
  }

  return {
    ok: true,
    schema: normalized.value as JsonSchemaObject,
  };
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (isPlainObject(value)) {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const entry = value[key];
      if (entry !== undefined) {
        sorted[key] = canonicalizeValue(entry);
      }
    }
    return sorted;
  }
  return value;
}

export function canonicalStringify(value: unknown): string {
  return JSON.stringify(canonicalizeValue(value));
}
