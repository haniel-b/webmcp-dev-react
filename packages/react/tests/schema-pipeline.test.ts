import { describe, expect, it, vi } from "vitest";
import { z as z4 } from "zod";
import { z as z3 } from "zod-v3";
import { validateJsonSchema } from "../src/schema/json-schema-validator.js";
import {
  canonicalStringify,
  normalizeJsonSchema,
} from "../src/schema/normalize.js";
import { resolveToolSchema } from "../src/schema/resolve.js";
import { convertZodV4ToJsonSchema } from "../src/schema/zod-v4.js";
import type { JsonSchemaObject, StandardSchemaV1 } from "../src/types.js";

describe("normalizeJsonSchema and canonicalStringify", () => {
  it("strips undefined keys recursively while preserving valid falsy JSON values", () => {
    const raw = {
      type: "object",
      description: undefined,
      properties: {
        count: { type: "number", minimum: 0, extra: undefined },
        flag: { type: "boolean", default: false },
        note: { type: "string", default: "" },
        nullable: { const: null },
      },
    };

    const result = normalizeJsonSchema(raw);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect("description" in result.schema).toBe(false);
      expect(result.schema).toEqual({
        type: "object",
        properties: {
          count: { type: "number", minimum: 0 },
          flag: { type: "boolean", default: false },
          note: { type: "string", default: "" },
          nullable: { const: null },
        },
      });
    }
  });

  it("rejects non-plain-object roots", () => {
    class CustomSchema {
      type = "object";
    }

    for (const invalid of [
      null,
      undefined,
      "string",
      42,
      true,
      [],
      () => ({}),
      new Date(),
      /abc/,
      new CustomSchema(),
    ]) {
      const result = normalizeJsonSchema(invalid);
      expect(result.ok).toBe(false);
    }
  });

  it("rejects circular references while permitting shared non-circular DAG nodes", () => {
    const cyclic: Record<string, unknown> = { type: "object" };
    cyclic.self = cyclic;
    const cyclicResult = normalizeJsonSchema(cyclic);
    expect(cyclicResult.ok).toBe(false);
    if (!cyclicResult.ok) {
      expect(cyclicResult.message).toMatch(/circular/i);
    }

    const cyclicArr: unknown[] = [];
    cyclicArr.push(cyclicArr);
    const cyclicArrResult = normalizeJsonSchema({ anyOf: cyclicArr });
    expect(cyclicArrResult.ok).toBe(false);

    const sharedProp = { type: "string" };
    const dag = {
      type: "object",
      properties: { a: sharedProp, b: sharedProp },
    };
    const dagResult = normalizeJsonSchema(dag);
    expect(dagResult.ok).toBe(true);
  });

  it("rejects functions, symbols, bigints, non-finite numbers, and undefined array items", () => {
    expect(normalizeJsonSchema({ fn: () => {} }).ok).toBe(false);
    expect(normalizeJsonSchema({ sym: Symbol("x") }).ok).toBe(false);
    expect(normalizeJsonSchema({ big: 10n }).ok).toBe(false);
    expect(normalizeJsonSchema({ nan: Number.NaN }).ok).toBe(false);
    expect(normalizeJsonSchema({ inf: Number.POSITIVE_INFINITY }).ok).toBe(false);
    expect(normalizeJsonSchema({ ninf: Number.NEGATIVE_INFINITY }).ok).toBe(false);
    expect(normalizeJsonSchema({ enum: ["a", undefined] }).ok).toBe(false);
  });

  it("produces deterministic key-sorted canonical fingerprints", () => {
    const a = {
      type: "object",
      required: ["id"],
      properties: { b: { type: "number" }, a: { type: "string" } },
    };
    const b = {
      properties: { a: { type: "string" }, b: { type: "number" } },
      required: ["id"],
      type: "object",
    };

    expect(canonicalStringify(a)).toBe(canonicalStringify(b));
  });
});

describe("resolveToolSchema — omitted & Standard Schema v1", () => {
  it("defaults omitted inputSchema to { type: 'object', properties: {} }", async () => {
    const resolved = resolveToolSchema(undefined);
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;

    expect(resolved.jsonSchema).toEqual({ type: "object", properties: {} });
    expect(await resolved.validate({})).toEqual({ ok: true, value: {} });
    const bad = await resolved.validate("not-an-object");
    expect(bad.ok).toBe(false);
  });

  it("resolves mock Standard JSON Schema v1 with target draft-2020-12 and async validation", async () => {
    const inputConverter = vi.fn(({ target }: { target: string }) => {
      expect(target).toBe("draft-2020-12");
      return {
        type: "object",
        properties: { email: { type: "string" } },
        required: ["email"],
        extra: undefined,
      };
    });

    const mockSchema: StandardSchemaV1<unknown, { email: string }> = {
      "~standard": {
        version: 1,
        vendor: "mock-std",
        jsonSchema: {
          input: inputConverter,
          output: () => ({ type: "object", properties: { ok: { type: "boolean" } } }),
        },
        validate: async (value: unknown) => {
          const obj = value as { email?: unknown };
          if (typeof obj?.email === "string" && obj.email.includes("@")) {
            return { value: { email: obj.email.trim().toLowerCase() } };
          }
          return {
            issues: [{ path: [{ key: "email" }], message: "Invalid email" }],
          };
        },
      },
    };

    const resolved = resolveToolSchema(mockSchema);
    expect(resolved.ok).toBe(true);
    expect(inputConverter).toHaveBeenCalledTimes(1);
    if (!resolved.ok) return;

    expect(resolved.jsonSchema).toEqual({
      type: "object",
      properties: { email: { type: "string" } },
      required: ["email"],
    });

    const valid = await resolved.validate({ email: "  USER@EXAMPLE.COM " });
    expect(valid).toEqual({ ok: true, value: { email: "user@example.com" } });

    const invalid = await resolved.validate({ email: "nope" });
    expect(invalid).toEqual({
      ok: false,
      issues: [{ path: ["email"], message: "Invalid email" }],
    });
  });

  it("rejects opaque Standard Schema v1 without ~standard.jsonSchema cleanly", () => {
    const opaque: StandardSchemaV1<unknown, string> = {
      "~standard": {
        version: 1,
        vendor: "opaque-lib",
        validate: (v) => ({ value: String(v) }),
      },
    };

    const resolved = resolveToolSchema(opaque);
    expect(resolved.ok).toBe(false);
    if (!resolved.ok) {
      expect(resolved.message).toContain("opaque-lib");
      expect(resolved.message).toContain("~standard.jsonSchema");
    }
  });
});

describe("resolveToolSchema — real Zod v4 & Zod v4 fallback AST walker", () => {
  it("converts and validates real Zod v4 schemas with descriptions, enums, defaults, and coercion", async () => {
    const schema = z4.object({
      query: z4.string().min(2).describe("Search query string"),
      status: z4.enum(["open", "closed"]).default("open").describe("Ticket status"),
      limit: z4.number().int().min(1).max(100).optional(),
    });

    const resolved = resolveToolSchema(schema);
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;

    const props = resolved.jsonSchema.properties as Record<string, JsonSchemaObject>;
    expect(resolved.jsonSchema.type).toBe("object");
    expect(props.query?.type).toBe("string");
    expect(props.query?.description).toBe("Search query string");
    expect(props.status?.enum).toEqual(["open", "closed"]);
    expect(props.status?.description).toBe("Ticket status");
    expect(resolved.jsonSchema.required).toContain("query");

    const ok = await resolved.validate({ query: "invoice" });
    expect(ok).toEqual({
      ok: true,
      value: { query: "invoice", status: "open" },
    });

    const fail = await resolved.validate({ query: "a", limit: 250 });
    expect(fail.ok).toBe(false);
    if (!fail.ok) {
      expect(fail.issues.some((i) => i.path.join(".") === "query")).toBe(true);
      expect(fail.issues.some((i) => i.path.join(".") === "limit")).toBe(true);
    }
  });

  it("supports Zod v4.0-v4.1 fallback AST conversion when ~standard.jsonSchema is absent", async () => {
    const base = z4.object({
      name: z4.string().min(1).max(50).describe("User name"),
      age: z4.number().int().min(0).max(150),
      active: z4.boolean().default(true),
      tags: z4.array(z4.string()).min(1).max(5).optional(),
      role: z4.enum(["admin", "member"]),
      version: z4.literal(2),
      note: z4.string().nullable(),
      meta: z4.record(z4.string(), z4.number()).optional(),
      pair: z4.tuple([z4.string(), z4.number()]).optional(),
      unionVal: z4.union([z4.string(), z4.number()]).optional(),
      readOnlyFlag: z4.boolean().readonly().optional(),
      piped: z4.string().pipe(z4.string().min(2)).optional(),
      anyVal: z4.any().optional(),
      unknownVal: z4.unknown().optional(),
    });

    const converted = convertZodV4ToJsonSchema(base, "input");
    const props = converted.properties as Record<string, JsonSchemaObject>;
    expect(converted.type).toBe("object");
    expect(props.name).toEqual({
      type: "string",
      minLength: 1,
      maxLength: 50,
      description: "User name",
    });
    expect(props.age).toEqual({ type: "integer", minimum: 0, maximum: 150 });
    expect(props.active).toEqual({ type: "boolean", default: true });
    expect(props.tags).toEqual({
      type: "array",
      items: { type: "string" },
      minItems: 1,
      maxItems: 5,
    });
    expect(props.role).toEqual({ type: "string", enum: ["admin", "member"] });
    expect(props.version).toEqual({ const: 2 });
    expect(props.note).toEqual({ anyOf: [{ type: "string" }, { type: "null" }] });
    expect(props.meta).toEqual({
      type: "object",
      additionalProperties: { type: "number" },
    });
    expect(props.pair).toEqual({
      type: "array",
      prefixItems: [{ type: "string" }, { type: "number" }],
      minItems: 2,
      maxItems: 2,
    });
    expect(props.unionVal).toEqual({
      anyOf: [{ type: "string" }, { type: "number" }],
    });
    expect(props.readOnlyFlag).toEqual({ type: "boolean", readOnly: true });
    expect(props.piped).toEqual({ type: "string" });
    expect(props.anyVal).toEqual({});
    expect(props.unknownVal).toEqual({});
    expect(converted.required).toEqual(["name", "age", "role", "version", "note"]);

    // Simulate Zod v4.0/4.1 where ~standard.jsonSchema does not exist
    const simulatedV40 = Object.create(base) as typeof base;
    Object.defineProperty(simulatedV40, "~standard", {
      value: {
        version: 1,
        vendor: "zod",
        validate: base["~standard"].validate,
      },
    });
    const resolvedFallback = resolveToolSchema(simulatedV40);
    expect(resolvedFallback.ok).toBe(true);
    if (resolvedFallback.ok) {
      expect(resolvedFallback.jsonSchema).toEqual(converted);
    }
  });
});

describe("resolveToolSchema — real Zod v3.24+ (zod-v3)", () => {
  it("converts and validates real Zod v3 schemas across core types", async () => {
    enum Priority {
      Low = "low",
      High = "high",
    }

    const schema = z3.object({
      title: z3.string().min(3).max(80).regex(/^[A-Z]/).describe("Task title"),
      email: z3.string().email().optional(),
      count: z3.number().int().min(1).max(50),
      enabled: z3.boolean().default(true),
      tags: z3.array(z3.string()).min(1).max(3).optional(),
      status: z3.enum(["todo", "done"]),
      priority: z3.nativeEnum(Priority),
      kind: z3.literal("task"),
      assignee: z3.string().nullable(),
      unionField: z3.union([z3.string(), z3.number()]).optional(),
      event: z3
        .discriminatedUnion("type", [
          z3.object({ type: z3.literal("click"), x: z3.number() }),
          z3.object({ type: z3.literal("key"), code: z3.string() }),
        ])
        .optional(),
      scores: z3.record(z3.number()).optional(),
      coords: z3.tuple([z3.number(), z3.number()]).optional(),
      refined: z3
        .string()
        .refine((v) => v.length > 0)
        .optional(),
      locked: z3.boolean().readonly().optional(),
      brandedId: z3.string().brand<"Id">().optional(),
      caught: z3.string().catch("fallback").optional(),
      piped: z3.string().pipe(z3.string().min(2)).optional(),
      anyField: z3.any().optional(),
      unknownField: z3.unknown().optional(),
    });

    const resolved = resolveToolSchema(schema);
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;

    const props = resolved.jsonSchema.properties as Record<string, JsonSchemaObject>;
    expect(resolved.jsonSchema.type).toBe("object");
    expect(props.title).toEqual({
      type: "string",
      minLength: 3,
      maxLength: 80,
      pattern: "^[A-Z]",
      description: "Task title",
    });
    expect(props.email).toEqual({ type: "string", format: "email" });
    expect(props.count).toEqual({ type: "integer", minimum: 1, maximum: 50 });
    expect(props.enabled).toEqual({ type: "boolean", default: true });
    expect(props.status).toEqual({ type: "string", enum: ["todo", "done"] });
    expect(props.priority).toEqual({ type: "string", enum: ["low", "high"] });
    expect(props.kind).toEqual({ const: "task" });
    expect(props.assignee).toEqual({
      anyOf: [{ type: "string" }, { type: "null" }],
    });
    expect(props.scores).toEqual({
      type: "object",
      additionalProperties: { type: "number" },
    });
    expect(props.coords).toEqual({
      type: "array",
      prefixItems: [{ type: "number" }, { type: "number" }],
      minItems: 2,
      maxItems: 2,
    });
    expect(props.locked).toEqual({ type: "boolean", readOnly: true });
    expect(resolved.jsonSchema.required).toEqual([
      "title",
      "count",
      "status",
      "priority",
      "kind",
      "assignee",
    ]);

    const valid = await resolved.validate({
      title: "Ship SDK",
      count: 5,
      status: "todo",
      priority: Priority.High,
      kind: "task",
      assignee: null,
    });
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect((valid.value as { enabled: boolean }).enabled).toBe(true);
    }

    const invalid = await resolved.validate({
      title: "bad",
      count: 0,
      status: "invalid",
      priority: Priority.Low,
      kind: "task",
      assignee: null,
    });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.issues.some((i) => i.path.join(".") === "title")).toBe(true);
      expect(invalid.issues.some((i) => i.path.join(".") === "count")).toBe(true);
      expect(invalid.issues.some((i) => i.path.join(".") === "status")).toBe(true);
    }
  });
});

describe("resolveToolSchema & validateJsonSchema — raw Draft 2020-12", () => {
  it("validates Draft 2020-12 keywords and reports field-level paths", async () => {
    const schema: JsonSchemaObject = {
      type: "object",
      required: ["id", "amount", "mode"],
      additionalProperties: false,
      properties: {
        id: { type: "string", minLength: 3, maxLength: 10, pattern: "^inv_[0-9]+$" },
        amount: {
          type: "number",
          exclusiveMinimum: 0,
          maximum: 1000,
        },
        mode: { enum: ["fast", "standard"] },
        version: { const: 1 },
        items: {
          type: "array",
          minItems: 1,
          maxItems: 3,
          prefixItems: [{ type: "string" }],
          items: { type: "integer" },
        },
        combo: {
          allOf: [{ type: "number" }, { minimum: 10 }],
        },
        choice: {
          oneOf: [{ type: "string" }, { type: "number" }],
        },
        notZero: {
          not: { const: 0 },
        },
      },
    };

    const resolved = resolveToolSchema(schema);
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;

    const valid = await resolved.validate({
      id: "inv_123",
      amount: 50,
      mode: "fast",
      version: 1,
      items: ["head", 1, 2],
      combo: 12,
      choice: "ok",
      notZero: 5,
    });
    expect(valid.ok).toBe(true);

    const invalid = await resolved.validate({
      id: "bad",
      amount: 0,
      mode: "unknown",
      version: 2,
      items: ["head", "not-int"],
      combo: 5,
      notZero: 0,
      extraKey: true,
    });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      const paths = invalid.issues.map((i) => i.path.join("."));
      expect(paths).toContain("id");
      expect(paths).toContain("amount");
      expect(paths).toContain("mode");
      expect(paths).toContain("version");
      expect(paths).toContain("items.1");
      expect(paths).toContain("combo");
      expect(paths).toContain("notZero");
      expect(paths).toContain("extraKey");
    }
  });

  it("guards invalid regex patterns safely without throwing uncaught exceptions", () => {
    const result = validateJsonSchema(
      {
        type: "object",
        properties: {
          code: { type: "string", pattern: "[unclosed" },
        },
      },
      { code: "abc" }
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues[0]?.path).toEqual(["code"]);
      expect(result.issues[0]?.message).toMatch(/invalid schema pattern/i);
    }
  });

  it("rejects non-object and circular raw schemas cleanly", () => {
    const badRoot = resolveToolSchema("primitive" as unknown as JsonSchemaObject);
    expect(badRoot.ok).toBe(false);

    const cyclic: Record<string, unknown> = { type: "object" };
    cyclic.properties = cyclic;
    const badCyclic = resolveToolSchema(cyclic);
    expect(badCyclic.ok).toBe(false);
  });
});
