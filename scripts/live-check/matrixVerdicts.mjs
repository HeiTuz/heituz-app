// verdicts.jsonl of the live matrix judge: one line per judged row with its verdict
// words and the measured numbers behind them. A restart reads it back, so the lane factors k measured by A5 and B5 and the
// sizes later rows compare to (B20 between B5 and B19) survive. The ledger stays the receipt; this file is the measurement.
import { appendFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { readLedger } from './matrixLedger.mjs';
import { kFor, K_INITIAL } from './matrixGrade.mjs';

export class VerdictStore {
  constructor(path, records = []) {
    this.path = path;
    this.latest = new Map();
    this.calibrations = new Map();
    this.acks = new Map(); // lane -> the k a person accepted (--accept-k); a drifted k stops every start until it is accepted
    this.fixedBaselines = new Set();
    for (const record of records) this.apply(record);
  }

  static async open(path) {
    return new VerdictStore(path, await readLedger(path)); // a JSON-lines reader, ENOENT -> []
  }

  apply(record) {
    if (record.type === 'grade-policy' && record.mode === 'fixed-baseline' && record.k === K_INITIAL[record.lane]) {
      this.fixedBaselines.add(record.lane);
      this.calibrations.set(record.lane, { lane: record.lane, k: record.k, initial: record.k, drift: 0, drifted: false, rowId: record.rowId, baselineFixed: true });
      return;
    }
    if (record.type === 'k-ack') {
      this.acks.set(record.lane, record.k);
      return;
    }
    this.latest.set(record.rowId, record);
    // A record-only calibration (grok B5) is kept on its line for the reader but never becomes the lane's k.
    if (record.calibration && !record.calibration.recordOnly && !this.fixedBaselines.has(record.calibration.lane)) this.calibrations.set(record.calibration.lane, { ...record.calibration, rowId: record.rowId });
  }

  /** Drifted calibrations (2.2) nobody has accepted yet: the run stops at its start while this is not empty. */
  unacknowledgedDrift() {
    return [...this.calibrations.values()].filter((entry) => entry.drifted && this.acks.get(entry.lane) !== entry.k);
  }

  /** The person's decision to go on with the measured k of a lane (--accept-k <lane>); it is a line of verdicts.jsonl. */
  async acknowledgeK(lane) {
    const entry = this.calibrations.get(lane);
    if (!entry?.drifted) throw Error('LIVE_CHECK_ACCEPT_K_NOT_DRIFTED');
    if (this.acks.get(lane) !== entry.k) await this.append({ type: 'k-ack', lane, k: entry.k });
  }

  get(rowId) {
    return this.latest.get(rowId) ?? null;
  }

  kOf(lane) {
    return kFor(lane, this.calibrations);
  }

  /** Width×height side `s = √(w·h)` of the first result of an earlier row, or null when it was not measured. */
  sideOf(rowId) {
    const side = this.get(rowId)?.measures?.images?.[0]?.s;
    return typeof side === 'number' ? side : null;
  }

  async append(record) {
    const line = { ...record, at: new Date().toISOString() };
    await mkdir(dirname(this.path), { recursive: true });
    await appendFile(this.path, `${JSON.stringify(line)}\n`);
    this.apply(line);
    return line;
  }
}
