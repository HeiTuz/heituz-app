const range = (prefix, first, last) => Array.from({ length: last - first + 1 }, (_, index) => `${prefix}${first + index}`);

export const STAGES = Object.freeze({
  preflight: { group: 'P0', ids: [...range('P0-', 1, 6), ...range('R0-', 1, 5)] },
  ratios: { group: 'A', ids: [...range('A', 1, 15), ...range('B', 1, 15), 'B18'] },
  '2k': { group: 'A', ids: ['A16', 'A18', 'A19', 'A20', 'B19', 'B20', 'B23', 'B24'] },
  options: { group: 'A', ids: [...range('A', 27, 35), ...range('B', 25, 33)] },
  limits: { group: 'A', ids: ['A39', 'B34', 'B35', 'A44', 'A45', 'B37', 'B38', 'A47', 'A48', 'B41', 'B42', 'A36', 'A37', 'A38', 'A43', 'B43', ...range('A', 23, 26)] },
  '4k': { group: 'A', ids: ['A17', 'A21', 'A22'] },
  probe: { group: 'A', ids: ['A40', 'A41', 'A42', 'A46', 'B16', 'B17', 'B21', 'B22', 'B36', 'B39', 'B40'] },
  video: { group: 'C', ids: [...range('C', 1, 13), 'C14', 'C15', 'C17', 'C16', 'C18', 'C19'] },
  merged: { group: 'D', ids: range('D', 1, 12) },
});
export const FOUR_K_APPROVAL = '4k 사용량 확인 후 계속 승인';
const firstFourKRow = ledger => ['A17', 'B21'].find(id => ledger.latest.get(id)?.phase === 'result');

export function stageGroup(stage) {
  if (!Object.hasOwn(STAGES, stage)) throw Error('LIVE_CHECK_STAGE_UNKNOWN');
  return STAGES[stage].group;
}
export function stageRows(rows, stage) {
  stageGroup(stage);
  const byId = new Map(rows.map((row) => [row.id, row]));
  return STAGES[stage].ids.flatMap((id) => byId.has(id) ? [byId.get(id)] : []);
}
export function fourKDetails(ledger) {
  const fourKRow = firstFourKRow(ledger) ?? 'A17', baselineRow = fourKRow === 'B21' ? 'B19' : 'A16';
  const before = ledger.latest.get(baselineRow)?.job?.meta;
  const after = ledger.latest.get(fourKRow)?.job?.meta;
  const baseline = before?.echo?.render?.usage ?? before?.usage ?? null;
  const measured = after?.echo?.render?.usage ?? after?.usage ?? null;
  const ratio = typeof baseline?.total_tokens === 'number' && baseline.total_tokens > 0 && typeof measured?.total_tokens === 'number'
    ? measured.total_tokens / baseline.total_tokens : null;
  const costRatio = typeof baseline?.cost_in_usd_ticks === 'number' && baseline.cost_in_usd_ticks > 0 && typeof measured?.cost_in_usd_ticks === 'number'
    ? measured.cost_in_usd_ticks / baseline.cost_in_usd_ticks : null;
  return { baselineRow, fourKRow, baselineUsage: baseline, fourKUsage: measured, renderTokenRatio: ratio, renderCostRatio: costRatio,
    baselineQuota: ledger.latest.get(baselineRow)?.quota?.delta ?? null, fourKQuota: ledger.latest.get(fourKRow)?.quota?.delta ?? null };
}
export async function acceptFourK(ledger, approval) {
  if (approval == null) return;
  if (approval !== FOUR_K_APPROVAL) throw Error('LIVE_CHECK_FOUR_K_APPROVAL_REQUIRED');
  if (!firstFourKRow(ledger)) throw Error('LIVE_CHECK_FOUR_K_RECEIPT_REQUIRED');
  if (!ledger.fourKApproved) await ledger.append({ type: 'checkpoint', name: '4k', decision: 'continue', approval, ...fourKDetails(ledger) });
}
export const needsFourKReview = (ledger) => !ledger.fourKApproved && firstFourKRow(ledger) !== undefined;
