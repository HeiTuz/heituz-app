import type Database from "better-sqlite3";
import { assignInputPorts, type CanvasEdgeShape } from "../shared/workflow/edgePorts.js";

/** `_meta` key that records the backfill has run. */
export const EDGE_PORTS_BACKFILL_KEY = "edge_ports_v1";

function parseObject(json: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(json);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * One-time conversion of stored sessions to explicit edge ports.
 *
 * Edges saved before P3 have only `sourceHandle` / `targetHandle` in their `data`; which
 * image edge was the edit source and which were references depended on edge order. This
 * writes `toPort` / `toIndex` into every edge, taking the edges of each session in
 * `rowid` order, which is the order `getSession` has always returned and the canvas has
 * always relied on. Edges that already have a port keep it, so a second run changes
 * nothing. `graph_version` is not bumped: the graph means exactly what it meant before.
 *
 * @returns the number of edges rewritten
 */
export function backfillEdgePorts(db: Database.Database): number {
  const loadNodes = db.prepare("SELECT id, data FROM nodes WHERE session_id = ?");
  const loadEdges = db.prepare("SELECT id, source, target, data FROM edges WHERE session_id = ? ORDER BY rowid");
  const update = db.prepare("UPDATE edges SET data = ? WHERE session_id = ? AND id = ?");

  let rewritten = 0;
  // `.immediate()` takes the write lock before the marker is read, so two starts racing on one
  // database file cannot both decide the backfill is still due: the second waits, then sees the marker.
  db.transaction(() => {
    if (db.prepare("SELECT 1 FROM _meta WHERE key = ?").get(EDGE_PORTS_BACKFILL_KEY)) return;
    const sessionIds = (db.prepare("SELECT DISTINCT session_id AS id FROM edges").all() as Array<{ id: string }>)
      .map((row) => row.id);
    for (const sessionId of sessionIds) {
      const nodes = (loadNodes.all(sessionId) as Array<{ id: string; data: string }>)
        .map((row) => ({ id: row.id, data: parseObject(row.data) }));
      const rows = (loadEdges.all(sessionId) as Array<{ id: string; source: string; target: string; data: string }>)
        .map((row) => ({ ...row, parsed: parseObject(row.data) }));
      const shapes: CanvasEdgeShape[] = rows.map((row) => ({
        id: row.id, source: row.source, target: row.target,
        targetHandle: typeof row.parsed.targetHandle === "string" ? row.parsed.targetHandle : null,
        toPort: row.parsed.toPort, toIndex: row.parsed.toIndex,
      }));
      const ports = assignInputPorts(nodes, shapes);
      for (const row of rows) {
        const port = ports.get(row.id);
        if (!port || (row.parsed.toPort === port.port && row.parsed.toIndex === port.index)) continue;
        update.run(JSON.stringify({ ...row.parsed, toPort: port.port, toIndex: port.index }), sessionId, row.id);
        rewritten += 1;
      }
    }
    db.prepare("INSERT OR IGNORE INTO _meta (key, value) VALUES (?, ?)").run(EDGE_PORTS_BACKFILL_KEY, String(Date.now()));
  }).immediate();
  return rewritten;
}
