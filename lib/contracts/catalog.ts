// Contract catalog (WP2 / 020) — the built-in HeiTuz contracts as one AI-facing catalog.
import { BUILTIN_TOOL_CONTRACTS } from "./builtins.js";
import type { ToolContract } from "./types.js";

/** Build the full catalog. Throws on duplicate ids (startup misconfiguration). */
export function buildCatalog(): ToolContract[] {
  const entries: ToolContract[] = [...BUILTIN_TOOL_CONTRACTS];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (seen.has(entry.id)) throw new Error(`duplicate tool contract id: ${entry.id}`);
    seen.add(entry.id);
  }
  return entries;
}

/** Additive summary for `heituz capabilities --json` (WP2 audit blocker 1). */
export function catalogSummary(entries: ToolContract[]): {
  total: number;
  namespaces: Record<string, { total: number; byAvailability: Record<string, number> }>;
} {
  const namespaces: Record<string, { total: number; byAvailability: Record<string, number> }> = {};
  for (const entry of entries) {
    const ns = (namespaces[entry.namespace] ??= { total: 0, byAvailability: {} });
    ns.total += 1;
    ns.byAvailability[entry.availability.state] = (ns.byAvailability[entry.availability.state] ?? 0) + 1;
  }
  return { total: entries.length, namespaces };
}
