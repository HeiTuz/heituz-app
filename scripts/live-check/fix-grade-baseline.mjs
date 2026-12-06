import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { acquireLock, Ledger, readLedger } from './matrixLedger.mjs';
import { VerdictStore } from './matrixVerdicts.mjs';
import { K_INITIAL, requestScale } from './matrixGrade.mjs';

export async function fixGradeBaseline(outDir, matrix, lane = 'gpt') {
  if (lane !== 'gpt') throw Error('FIXED_BASELINE_LANE_NOT_APPROVED');
  const ledgerPath = join(outDir, 'ledger.jsonl');
  const release = await acquireLock(ledgerPath);
  try {
    const ledger = new Ledger(ledgerPath, await readLedger(ledgerPath));
    if (ledger.unresolved().length) throw Error('FIXED_BASELINE_UNKNOWN_PENDING');
    const store = await VerdictStore.open(join(outDir, 'verdicts.jsonl'));
    if (store.fixedBaselines.has(lane)) return;
    if (!store.get('A5')?.calibration) throw Error('FIXED_BASELINE_MEASUREMENT_REQUIRED');
    await store.append({ type: 'grade-policy', mode: 'fixed-baseline', lane, k: K_INITIAL[lane], rowId: 'A5',
      decision: '사용자 승인: 1k 기준 배율 유지, 비율별 확대·축소율 별도 기록' });
    for (const row of matrix.rows.filter(row => String(row.lane).startsWith('gpt'))) {
      const prior = store.get(row.id);
      if (!prior?.measures?.images?.length) continue;
      await store.append({ ...prior, measures: { ...prior.measures, requestScale: prior.measures.images.map(image => requestScale(row, image.w, image.h)) },
        verdicts: prior.verdicts.filter(word => word !== 'k-drift'),
        ...(prior.calibration ? { calibration: { ...prior.calibration, recordOnly: true, drifted: false, baselineFixed: true } } : {}),
        correction: { reason: 'separate-request-scale-from-grade-baseline', previousAt: prior.at } });
    }
    await ledger.append({ type: 'checkpoint', name: 'grade-policy', lane, mode: 'fixed-baseline', k: K_INITIAL[lane] });
  } finally { await release(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const matrix = JSON.parse(await readFile(new URL('./matrix-20261014.json', import.meta.url), 'utf8'));
  await fixGradeBaseline(resolve('output/live-check/matrix-20261014'), matrix);
  console.log('1k 기준 배율 유지 승인 기록 완료. 생성 요청은 보내지 않았다.');
}
