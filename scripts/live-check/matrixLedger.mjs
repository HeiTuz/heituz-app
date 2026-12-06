// Append-only run ledger of the live matrix executor.
// One JSON object per line. The ledger is the receipt: a restart reads it back and never resends a row that has
// an entry saying it was sent. Line kinds:
//   row/intent    written BEFORE the POST: requestId and the units reserved against the approved maximum
//   row/result    the row came back: verdict words, units actually counted, job summary
//   row/skip      the row was not sent; `final` says whether a later run may decide differently
//   row/record    a reuse row noted without a send
//   row/abandon   the operator gave up on an unknown row (--abandon)
//   header        sha256 of the matrix this ledger belongs to, written once; another matrix cannot continue the ledger
//   judgment      pass/fail words set afterwards by a judge; the executor's outcome words (accepted, refused...) stay
//   config        a server setting changed (phase before) and restored (phase restored)
//   stop          why a run ended early
import { appendFile, mkdir, open, readFile, rm } from 'node:fs/promises';
import { dirname } from 'node:path';

export async function readLedger(path) {
  let text;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
  return text.split('\n').filter(Boolean).map((line, index) => {
    try { return JSON.parse(line); } catch { throw Error(`LIVE_CHECK_LEDGER_CORRUPT_LINE_${index + 1}`); }
  });
}

/** Takes `<ledger>.lock` (created exclusively) for the length of a run; a lock left by a killed run is removed by hand. */
export async function acquireLock(ledgerPath) {
  const lock = `${ledgerPath}.lock`;
  await mkdir(dirname(ledgerPath), { recursive: true });
  let handle;
  try {
    handle = await open(lock, 'wx');
  } catch (error) {
    if (error?.code === 'EEXIST') throw Error(`LIVE_CHECK_LEDGER_LOCKED ${lock} (다른 실행기가 돌고 있지 않은 것을 확인한 뒤 이 파일을 지운다)`, { cause: error });
    throw error;
  }
  await handle.writeFile(`${process.pid}\n`);
  await handle.close();
  return () => rm(lock, { force: true });
}

// Words only a judge gives; the others in a row's verdicts are the executor's outcome words and survive a judgment.
const JUDGE_WORDS = new Set(['pass', 'fail', 'judge-pending']);

export class Ledger {
  constructor(path, entries = []) {
    this.path = path;
    this.latest = new Map(); // rowId -> newest row entry (judgment lines amend it)
    this.charges = new Map(); // requestId -> { rowId, image?, video? }: the reservation, replaced by the counted units on result
    this.openConfigs = new Map(); // rowId -> config entry still waiting for its restore
    this.timedOut = new Set(); // timeoutCountsAsFailure scopes that already timed out (e.g. "4k")
    this.fourKApproved = false;
    for (const entry of entries) this.apply(entry);
  }

  apply(entry) {
    if (entry.type === 'row') this.applyRow(entry);
    else if (entry.type === 'judgment') {
      const current = this.latest.get(entry.rowId);
      if (current) this.latest.set(entry.rowId, { ...current, verdicts: [...new Set([...(current.verdicts ?? []).filter((word) => !JUDGE_WORDS.has(word)), ...entry.verdicts])], judged: true });
    } else if (entry.type === 'header') this.matrixSha = entry.matrixSha256;
    else if (entry.type === 'checkpoint' && entry.name === '4k' && entry.decision === 'continue') this.fourKApproved = true;
    else if (entry.type === 'config') {
      if (entry.phase === 'before') this.openConfigs.set(entry.rowId, entry);
      else this.openConfigs.delete(entry.rowId);
    }
  }

  async bindMatrix(sha) {
    if (this.matrixSha === undefined) await this.append({ type: 'header', matrixSha256: sha });
    else if (this.matrixSha !== sha) throw Error('LIVE_CHECK_LEDGER_MATRIX_MISMATCH');
  }

  applyRow(entry) {
    this.latest.set(entry.rowId, entry);
    if (entry.phase === 'intent') this.charges.set(entry.requestId, { rowId: entry.rowId, ...entry.reserved });
    if (entry.phase === 'result') {
      this.charges.set(entry.requestId, { rowId: entry.rowId, ...entry.counted });
      if (entry.timeoutScope) this.timedOut.add(entry.timeoutScope);
    }
  }

  async append(entry) {
    const line = { ...entry, at: new Date().toISOString() };
    await mkdir(dirname(this.path), { recursive: true });
    await appendFile(this.path, `${JSON.stringify(line)}\n`);
    this.apply(line);
    return line;
  }

  /** Units (image or video) charged so far to the rows of the given groups, reservations included. */
  spent(unit, groups, rowsById) {
    let total = 0;
    for (const charge of this.charges.values()) {
      if (groups.includes(rowsById.get(charge.rowId)?.group)) total += charge[unit] ?? 0;
    }
    return total;
  }

  /** Rows whose newest entry is a send that never came back clearly: intent only, or a result that says unknown. */
  unresolved() {
    return [...this.latest.values()].filter(isUnresolved);
  }

  danglingConfigs() {
    return [...this.openConfigs.values()];
  }
}

export function isUnresolved(entry) {
  if (entry.phase === 'intent') return true;
  return entry.phase === 'result' && (entry.verdicts ?? []).includes('unknown');
}
