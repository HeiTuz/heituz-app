import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { acquireLock, Ledger, readLedger } from './matrixLedger.mjs';
import { VerdictStore } from './matrixVerdicts.mjs';
import { logHandler } from './matrixJudgeMethods.mjs';
import { wordsOf } from './matrixJudge.mjs';

export async function correctLogVerdicts(outDir, matrix) {
  const ledgerPath = join(outDir, 'ledger.jsonl'), release = await acquireLock(ledgerPath);
  try {
    const ledger = new Ledger(ledgerPath, await readLedger(ledgerPath));
    const store = await VerdictStore.open(join(outDir, 'verdicts.jsonl'));
    for (const id of ['B32', 'B33']) {
      const row = matrix.rows.find(item => item.id === id), receipt = ledger.latest.get(id), prior = store.get(id);
      if (!row || receipt?.phase !== 'result' || receipt.outcome !== 'accepted' || !prior?.gates) continue;
      if (prior.correction?.reason === 'log-expectation-fields') {
        if (!receipt.judged) await ledger.append({ type: 'judgment', rowId: id, verdicts: prior.verdicts, reason: 'log-expectation-fields' });
        continue;
      }
      const call = { expect: row.judge.expect ?? {}, meta: receipt.job?.meta ?? {}, measures: { ...prior.measures },
        gates: prior.gates.filter(item => item.method !== 'log'), extra: new Set(prior.verdicts.filter(word => !['pass', 'fail', 'accepted-only'].includes(word))) };
      logHandler(call);
      const verdicts = wordsOf(call);
      await store.append({ ...prior, verdicts, gates: call.gates, measures: call.measures,
        correction: { reason: 'log-expectation-fields', previousAt: prior.at, previousVerdicts: prior.verdicts } });
      await ledger.append({ type: 'judgment', rowId: id, verdicts, reason: 'log-expectation-fields' });
    }
  } finally { await release(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const matrix = JSON.parse(await readFile(new URL('./matrix-20261014.json', import.meta.url), 'utf8'));
  await correctLogVerdicts(resolve('output/live-check/matrix-20261014'), matrix);
  console.log('기존 로그 판정 정정 완료. 생성 요청은 보내지 않았다.');
}
