// AI discovery surface (070 WP7): envelope, catalog version, and tool projections.
// Pure functions shared by the CLI and the /api/contracts route.
// Design evidence: devlog 071 (gh/cargo/MCP/RFC 9457).
import { randomBytes } from "node:crypto";
import { canonicalHash } from "./hash.js";
import type { Availability, ToolContract, TypedErrorCode } from "./types.js";

export const DISCOVERY_SCHEMA_VERSION = 1;

export interface EnvelopeMeta {
  catalogVersion: string;
  cliVersion: string;
}

function envelopeBase(meta: EnvelopeMeta) {
  return {
    catalogVersion: meta.catalogVersion,
    schemaVersion: DISCOVERY_SCHEMA_VERSION,
    cliVersion: meta.cliVersion,
    requestId: `disc_${Date.now()}_${randomBytes(3).toString("hex")}`,
    generatedAt: new Date().toISOString(),
  };
}

export function okEnvelope(data: unknown, meta: EnvelopeMeta) {
  return { ok: true as const, data, ...envelopeBase(meta) };
}

export function errorEnvelope(code: TypedErrorCode | "server_error", message: string, meta: EnvelopeMeta, retryable = false) {
  return { ok: false as const, error: { code, message, retryable }, ...envelopeBase(meta) };
}

/** Deterministic catalog version: canonical hash over stable per-tool identity. */
export function catalogVersion(entries: ToolContract[]): string {
  return canonicalHash(entries.map((e) => ({ id: e.id, hash: canonicalHash(e.inputSchema) })));
}

export interface ToolSummaryRow {
  id: string;
  namespace: string;
  availability: Availability;
  description: string;
}

/** Progressive disclosure (071): list returns summaries; show returns everything. */
export function buildToolsList(entries: ToolContract[]): ToolSummaryRow[] {
  return entries.map((entry) => ({
    id: entry.id,
    namespace: entry.namespace,
    availability: entry.availability,
    description: ((entry.description || "").split("\n")[0] ?? "").slice(0, 140),
  }));
}

export function buildToolShow(entry: ToolContract) {
  return { ...entry };
}
