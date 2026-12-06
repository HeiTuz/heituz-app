import type Database from "better-sqlite3";

/**
 * A hold the user chose to stop seeing (schema 8, `hold_dismissals`). The table is the user's decision about an attempt in doubt, not
 * a fact about the attempt: the attempt keeps its state and its evidence, and a dismissal only takes it out of the places that
 * ask "is something in doubt here?" - the node's lock, the wish's lock and the lists. This module owns what "dismissed" means, so
 * the gates and the read model cannot drift apart.
 */

/** SQL: true for an attempt (a row aliased `alias`) that has a dismissal which was not undone. */
export function activeDismissalSql(alias: string): string {
  return `EXISTS (SELECT 1 FROM hold_dismissals hd WHERE hd.attempt_id = ${alias}.id AND hd.revoked_at IS NULL)`;
}

/** When each of these attempts was dismissed (the active dismissal's time); an attempt with none is absent from the map. */
export function activeDismissalsOf(db: Database.Database, attemptIds: readonly string[]): Map<string, number> {
  const found = new Map<string, number>();
  const unique = [...new Set(attemptIds)];
  for (let offset = 0; offset < unique.length; offset += 500) {
    const chunk = unique.slice(offset, offset + 500);
    const marks = chunk.map(() => "?").join(", ");
    const rows = db.prepare(`SELECT attempt_id AS attemptId, created_at AS createdAt FROM hold_dismissals WHERE revoked_at IS NULL AND attempt_id IN (${marks})`)
      .all(...chunk) as Array<{ attemptId: string; createdAt: number }>;
    for (const row of rows) found.set(row.attemptId, row.createdAt);
  }
  return found;
}

/** The resolver the read model takes: the time an attempt was dismissed, or null. */
export type DismissalResolver = (attemptId: string) => number | null;

/**
 * The resolver for the attempts of one view, read with one query for all of them (a list of runs builds one view per run, so a query per
 * attempt would multiply). The ids are required: an attempt that is not among them would read as "not dismissed".
 */
export function dismissalResolver(db: Database.Database, attempts: ReadonlyArray<{ readonly id: string }>): DismissalResolver {
  const found = activeDismissalsOf(db, attempts.map((attempt) => attempt.id));
  return (attemptId) => found.get(attemptId) ?? null;
}
