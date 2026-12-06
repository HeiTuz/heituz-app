// Canonical (recursively key-sorted) JSON serialization and hashing for contract catalogs.
import { createHash } from "node:crypto";

/** Deterministic serialization: recursively sorts object keys. */
export function canonicalStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalStringify(item)).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalStringify(v)}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function canonicalHash(value: unknown): string {
  return "sha256:" + createHash("sha256").update(canonicalStringify(value)).digest("hex");
}
