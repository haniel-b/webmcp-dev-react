import type { RequireConfirmOption, WebMCPToolAnnotations } from "../types.js";

const ALLOWED_ANNOTATION_KEYS = [
  "readOnlyHint",
  "consequentialHint",
  "untrustedContentHint",
  "debugging",
] as const;

export function sanitizeToolAnnotations(
  annotations?: WebMCPToolAnnotations,
  requireConfirm?: RequireConfirmOption
): WebMCPToolAnnotations | undefined {
  const sanitized: WebMCPToolAnnotations = {};

  if (annotations !== null && typeof annotations === "object") {
    const source = annotations as Record<string, unknown>;
    for (const key of ALLOWED_ANNOTATION_KEYS) {
      const value = source[key];
      if (typeof value === "boolean") {
        sanitized[key] = value;
      }
    }
  }

  if (Boolean(requireConfirm) && sanitized.consequentialHint === undefined) {
    sanitized.consequentialHint = true;
  }

  return Object.keys(sanitized).length > 0 ? sanitized : undefined;
}
