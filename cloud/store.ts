import type Database from 'better-sqlite3';
import { z } from 'zod';

const rowSchema = z.object({ value: z.string() });
const entryRowSchema = z.object({ id: z.string(), value: z.string() });
const idRowSchema = z.object({ id: z.string() });

function storeReaders(db: Database.Database) {
  return {
    get<T>(scope: string, id: string, schema: z.ZodType<T>): T | undefined {
      const row = db.prepare('SELECT value FROM cloud_records WHERE scope=? AND id=?').get(scope, id);
      return row === undefined ? undefined : schema.parse(JSON.parse(rowSchema.parse(row).value));
    },
    list<T>(scope: string, schema: z.ZodType<T>): T[] {
      return db.prepare('SELECT value FROM cloud_records WHERE scope=? ORDER BY id').all(scope)
        .map(row => schema.parse(JSON.parse(rowSchema.parse(row).value)));
    },
    listEntries<T>(scope: string, schema: z.ZodType<T>): Array<{ id: string; value: T }> {
      return db.prepare('SELECT id, value FROM cloud_records WHERE scope=? ORDER BY id').all(scope)
        .map(row => {
          const parsed = entryRowSchema.parse(row);
          return { id: parsed.id, value: schema.parse(JSON.parse(parsed.value)) };
        });
    },
    /** value의 최상위 accountId/state가 values 중 하나인 행만 id 순으로 읽는다. */
    listWhere<T>(scope: string, field: 'accountId' | 'state', values: readonly string[], schema: z.ZodType<T>): T[] {
      if (!values.length) return [];
      const marks = values.map(() => '?').join(',');
      return db.prepare(`SELECT value FROM cloud_records WHERE scope=? AND json_extract(value, '$.${field}') IN (${marks}) ORDER BY id`)
        .all(scope, ...values).map(row => schema.parse(JSON.parse(rowSchema.parse(row).value)));
    },
    listWhereEntries<T>(scope: string, field: 'accountId' | 'state', values: readonly string[], schema: z.ZodType<T>): Array<{ id: string; value: T }> {
      if (!values.length) return [];
      const marks = values.map(() => '?').join(',');
      return db.prepare(`SELECT id, value FROM cloud_records WHERE scope=? AND json_extract(value, '$.${field}') IN (${marks}) ORDER BY id`)
        .all(scope, ...values).map(row => {
          const parsed = entryRowSchema.parse(row);
          return { id: parsed.id, value: schema.parse(JSON.parse(parsed.value)) };
        });
    },
    idsByValue(scope: string, value: unknown): string[] {
      return db.prepare('SELECT id FROM cloud_records WHERE scope=? AND value=? ORDER BY id')
        .all(scope, JSON.stringify(value))
        .map(row => idRowSchema.parse(row).id);
    },
    listIds(scope: string): string[] {
      return db.prepare('SELECT id FROM cloud_records WHERE scope=? ORDER BY id').all(scope)
        .map(row => idRowSchema.parse(row).id);
    },
  };
}

function storeMutators(db: Database.Database) {
  return {
    removeExpired(scope: string, now: number): number {
      return db.prepare("DELETE FROM cloud_records WHERE scope=? AND json_extract(value, '$.expiresAt') <= ?").run(scope, now).changes;
    },
    transaction<T>(run: () => T): T { return db.transaction(run).immediate(); },
    put(scope: string, id: string, value: unknown) {
      db.prepare(`INSERT INTO cloud_records VALUES (?,?,?)
        ON CONFLICT(scope,id) DO UPDATE SET value=excluded.value`).run(scope, id, JSON.stringify(value));
    },
    insert(scope: string, id: string, value: unknown) {
      db.prepare('INSERT INTO cloud_records VALUES (?,?,?)').run(scope, id, JSON.stringify(value));
    },
    remove(scope: string, id: string) {
      db.prepare('DELETE FROM cloud_records WHERE scope=? AND id=?').run(scope, id);
    },
    removeWhere(scope: string, field: 'accountId' | 'state', values: readonly string[]): number {
      if (!values.length) return 0;
      const marks = values.map(() => '?').join(',');
      return db.prepare(`DELETE FROM cloud_records WHERE scope=? AND json_extract(value, '$.${field}') IN (${marks})`)
        .run(scope, ...values).changes;
    },
    removeByIds(scope: string, ids: readonly string[]): number {
      let total = 0;
      const stmt = db.prepare('DELETE FROM cloud_records WHERE scope=? AND id=?');
      for (const id of ids) total += stmt.run(scope, id).changes;
      return total;
    },
  };
}

/** 별도 cloud DB만 주입한다. 앱 DB나 홈 경로를 열지 않는다. */
export function createCloudStore(db: Database.Database) {
  db.pragma('foreign_keys = ON');
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = FULL');
  db.exec(`CREATE TABLE IF NOT EXISTS cloud_records (
    scope TEXT NOT NULL, id TEXT NOT NULL, value TEXT NOT NULL,
    PRIMARY KEY(scope, id))`);
  // 표현식이 listWhere의 json_extract와 글자까지 같아야 인덱스를 탄다. 기존 행은 생성 시 색인된다.
  for (const field of ['accountId', 'state']) {
    db.exec(`CREATE INDEX IF NOT EXISTS cloud_records_${field} ON cloud_records(scope, json_extract(value, '$.${field}'))`);
  }
  return {
    ready() { db.prepare('SELECT 1').get(); },
    ...storeReaders(db),
    ...storeMutators(db),
  };
}
export type CloudStore = ReturnType<typeof createCloudStore>;
