/** The newest row of each message: the log keeps every toast, the stack shows the same words once. */
export function distinctToastRows<T extends { readonly id: number | string; readonly message: string; readonly error: boolean }>(rows: readonly T[]): (T & { readonly sameIds: readonly (T["id"])[] })[] {
  const ids = new Map<string, T["id"][]>();
  const keyOf = (row: T) => `${row.error ? 1 : 0}:${row.message}`;
  for (const row of rows) ids.set(keyOf(row), [...(ids.get(keyOf(row)) ?? []), row.id]);
  const newest = rows.filter((row, index) => !rows.slice(index + 1).some((later) => keyOf(later) === keyOf(row)));
  return newest.map((row) => ({ ...row, sameIds: ids.get(keyOf(row)) ?? [row.id] }));
}
