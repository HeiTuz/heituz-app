// Reports of the live matrix run: review.html puts each row's reference tiles and
// results side by side for a person to look at (a reference record, never a gate), and buildResultsDraft turns the ledger and
// verdicts.jsonl into the text of the results document. The draft is a string; nothing here writes into docs/.
import { mkdir, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { Ledger } from './matrixLedger.mjs';
import { fixtureFile } from './matrixRequest.mjs';
import { VerdictStore } from './matrixVerdicts.mjs';

const escapeHtml = (value) => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const cell = (value) => String(value ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
const posix = (path) => path.split(sep).join('/');
const VIDEO_EXT = /\.(mp4|webm|mov)$/i;
const PICTURE_ROLES = new Set(['references', 'image', 'image+mask', 'sourceImage']);
const PASS_WORDS = new Set(['pass', 'grade-match']);

const requestText = (row) => Object.entries(row.body ?? {}).filter(([key]) => key !== 'async').map(([key, value]) => `${key}=${typeof value === 'object' ? JSON.stringify(value) : value}`).join(' · ');

function chip(word) {
  const kind = PASS_WORDS.has(word) ? 'good' : /^(fail|mismatch|rotated|grade-down|k-drift|echo-mismatch)$/.test(word) ? 'bad' : 'plain';
  return `<span class="chip ${kind}">${escapeHtml(word)}</span>`;
}

function mediaTag(src, caption) {
  const url = escapeHtml(encodeURI(src));
  const media = VIDEO_EXT.test(src) ? `<video controls preload="metadata" src="${url}"></video>` : `<img loading="lazy" src="${url}" alt="">`;
  return `<figure>${media}<figcaption>${escapeHtml(caption)}</figcaption></figure>`;
}

function rowSection(row, record, fixturesRel) {
  const refs = PICTURE_ROLES.has(row.fixtureRole) ? (row.fixtures ?? []).map((name) => mediaTag(`${fixturesRel}/${fixtureFile(name)}`, name)).join('') : '';
  const results = (record.files ?? []).map((file) => mediaTag(file.saved, `${file.name} (${file.bytes} B)`)).join('');
  const detail = record.error ? `판정하지 못함: ${record.error}` : JSON.stringify(record.measures ?? {}, null, 1);
  return `<section id="${escapeHtml(row.id)}"><h2>${escapeHtml(row.id)} <small>${escapeHtml(row.label)}</small></h2>
<p class="req">요청 ${escapeHtml(requestText(row))}${row.fixtures?.length ? ` · 입력 ${escapeHtml(row.fixtures.join(', '))}` : ''}</p>
<p>${(record.verdicts ?? []).map(chip).join(' ')}</p>
<div class="side">${refs ? `<div class="refs">${refs}</div>` : ''}<div class="results">${results || '<p>결과 파일 없음</p>'}</div></div>
<details><summary>측정값</summary><pre>${escapeHtml(detail)}</pre></details></section>`;
}

const STYLE = `:root{color-scheme:light dark;--line:#8886}body{font:14px/1.5 system-ui,sans-serif;margin:0 auto;max-width:1100px;padding:16px}
section{border-top:1px solid var(--line);padding:12px 0}h2{font-size:16px;margin:0}h2 small{font-weight:400;opacity:.7}
.req{opacity:.75;margin:4px 0}.chip{border:1px solid var(--line);border-radius:10px;padding:0 8px;font-size:12px}.chip.good{border-color:#2a8f4a}.chip.bad{border-color:#c43b3b}
.side{display:flex;flex-wrap:wrap;gap:16px;align-items:flex-start}.refs,.results{display:flex;flex-wrap:wrap;gap:8px}
figure{margin:0}figure img{max-width:200px;max-height:200px;display:block}.results figure img,.results figure video{max-width:360px;max-height:360px;display:block}
figcaption{font-size:11px;opacity:.7;word-break:break-all}pre{overflow:auto;font-size:12px}`;

/**
 * @param {{ matrix: { rows: object[] }, records: Iterable<object>, fixturesRel: string, date?: string }} input
 *   records: the newest verdicts.jsonl line of each judged row; fixturesRel: the fixtures folder relative to review.html
 */
export function buildReviewHtml({ matrix, records, fixturesRel, date = '' }) {
  const byId = new Map([...records].map((record) => [record.rowId, record]));
  const sections = matrix.rows.filter((row) => byId.has(row.id)).map((row) => rowSection(row, byId.get(row.id), fixturesRel));
  return `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>실호출 매트릭스 확인 페이지</title><style>${STYLE}</style></head><body>
<h1>실호출 매트릭스 확인 페이지 ${escapeHtml(date)}</h1>
<p>사람이 눈으로 보는 참고 기록이다. 판정과 사다리 진행에는 쓰이지 않는다(2.3). 판정 단어는 실행기가 잰 값이다.</p>
${sections.join('\n') || '<p>판정한 줄이 아직 없다.</p>'}
</body></html>
`;
}

/** Writes <outDir>/review.html from the run folder's verdicts.jsonl. fixturesDir is linked by a path relative to outDir. */
export async function writeReview({ matrix, outDir, fixturesDir, date }) {
  const store = await VerdictStore.open(join(outDir, 'verdicts.jsonl'));
  const html = buildReviewHtml({ matrix, records: store.latest.values(), fixturesRel: posix(relative(outDir, fixturesDir)) || '.', date });
  await mkdir(outDir, { recursive: true });
  const path = join(outDir, 'review.html');
  await writeFile(path, html);
  return path;
}

// --- results draft ---

function measuredText(record) {
  const image = record?.measures?.images?.[0];
  const ratio = record?.measures?.ratio?.[0];
  const video = record?.measures?.video;
  if (image) return `${image.w}×${image.h}, 긴 변 ${image.longSide}, ${image.tier}${ratio ? `, e=${(ratio.e * 100).toFixed(1)}%` : ''}`;
  if (video) return `${video.width}×${video.height}, ${video.duration?.toFixed(1) ?? '?'}초${video.hasAudio ? ', 오디오 있음' : ''}`;
  return record?.error ? `판정 못 함(${record.error})` : '';
}

function statusOf(entry, record) {
  if (!entry) return '아직 안 돌림';
  if (entry.phase === 'skip') return entry.status;
  if (entry.phase === 'record') return '재사용(기록)';
  if (entry.status === 'abandoned') return '폐기, 미판정';
  if (entry.phase === 'intent') return '결과 미확인';
  return (entry.verdicts ?? record?.verdicts ?? []).join(', '); // the ledger line holds the executor's words and the judge's together
}

function summaryLines(latest, entries, store) {
  const results = [...new Map(entries.filter((entry) => entry.type === 'row' && entry.phase === 'result').map(entry => [entry.requestId ?? entry, entry])).values()];
  const spent = results.reduce((sum, entry) => ({ image: sum.image + (entry.counted?.image ?? 0), video: sum.video + (entry.counted?.video ?? 0) }), { image: 0, video: 0 });
  const words = (entry) => new Set(entry.verdicts ?? []);
  const sent = [...latest.values()].filter((entry) => entry.phase === 'result');
  const lines = [
    `- 보낸 줄 ${sent.length}, 건너뜀 ${[...latest.values()].filter((entry) => entry.phase === 'skip').length}, 폐기 ${[...latest.values()].filter((entry) => entry.status === 'abandoned').length}`,
    `- 판정: 통과 ${sent.filter((entry) => words(entry).has('pass')).length}, 실패 ${sent.filter((entry) => words(entry).has('fail')).length}, 수용만(적용 미확인) ${sent.filter((entry) => words(entry).has('accepted-only')).length}, 판정 보류 ${sent.filter((entry) => words(entry).has('judge-pending')).length}`,
    `- 센 사용량: 이미지 ${spent.image}장, 영상 ${spent.video}편 (과금 전 거절 추정도 센 최대값)`,
  ];
  for (const [lane, calibration] of store.calibrations) lines.push(`- k_${lane} = ${calibration.k.toFixed(4)} (시작값 ${calibration.initial.toFixed(4)}, 차이 ${(calibration.drift * 100).toFixed(1)}%${calibration.drifted ? ', 3% 초과: 경계를 다시 정해야 한다' : ''})`);
  return lines;
}

function groupTable(matrix, group, latest, store) {
  const rows = matrix.rows.filter((row) => row.group === group);
  const lines = [`### 묶음 ${group}`, '', '| 번호 | 요청 | 실측 | 판정 |', '| --- | --- | --- | --- |'];
  for (const row of rows) lines.push(`| ${row.id} | ${cell(row.label)} | ${cell(measuredText(store.get(row.id)))} | ${cell(statusOf(latest.get(row.id), store.get(row.id)))} |`);
  return lines;
}

const hasWord = (entry, word) => (entry?.verdicts ?? []).includes(word);

function followUps(matrix, latest) {
  const stars = matrix.rows.filter((row) => row.beyondLimit && hasWord(latest.get(row.id), 'accepted') && !hasWord(latest.get(row.id), 'refused'));
  const open = matrix.rows.filter((row) => ['judge-pending', 'accepted-only', 'unknown'].some((word) => hasWord(latest.get(row.id), word)));
  return [
    '## 앱 상한 변경 후보 (★)', '', stars.length ? stars.map((row) => `- ${row.id}: ${cell(row.label)}`).join('\n') : '- 없음', '',
    '## 확인이 남은 줄', '', open.length ? open.map((row) => `- ${row.id}: ${(latest.get(row.id).verdicts).join(', ')}`).join('\n') : '- 없음', '',
  ];
}

/**
 * Text of the results document: summary, one table per group, ★ candidates and rows still open.
 * @param {{ matrix: { rows: object[] }, entries: object[], records: object[], date: string }} input
 *   entries: ledger lines; records: verdicts.jsonl lines. Pure: the caller decides whether and where it is written.
 */
export function buildResultsDraft({ matrix, entries, records, date }) {
  const latest = new Ledger(null, entries.filter((entry) => entry.type === 'row' || entry.type === 'judgment')).latest;
  const store = new VerdictStore(null, records);
  const groups = [...new Set(matrix.rows.map((row) => row.group))].filter((group) => matrix.rows.some((row) => row.group === group && latest.has(row.id)));
  return [
    `# GPT·Grok 옵션 실호출 검증 결과 (${date}, 초안)`, '',
    '실행기가 응답과 결과 파일에서 잰 값으로 만든 초안이다. 사람이 눈으로 본 판정은 들어 있지 않다. review.html과 대조해 고친 뒤 확정한다.', '',
    '## 요약', '', ...summaryLines(latest, entries, store), '',
    '## 줄별 결과', '', ...groups.flatMap((group) => [...groupTable(matrix, group, latest, store), '']),
    ...followUps(matrix, latest),
  ].join('\n');
}
