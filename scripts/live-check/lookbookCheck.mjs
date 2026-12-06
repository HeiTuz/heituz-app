#!/usr/bin/env node
// 룩북 재현도 측정 도구. 하위 명령 둘.
//   ramp  KIE 동시 제출 한계 찾기. 기본은 dry-run, 실제 호출은 --live --max-images <n> 둘 다 있어야 한다.
//     scripts/isolated.sh node --import tsx scripts/live-check/lookbookCheck.mjs ramp --steps 1,2,3,5,10 [--ref photo.jpg] [--continue]
//     실제 호출(사람의 셸, 격리 밖): node --import tsx scripts/live-check/lookbookCheck.mjs ramp --steps 1,2,3 --live --max-images 6
//   sheet 원본(왼쪽)과 결과(줄지어)를 한 장으로, 채점용 CSV 틀과 함께.
//     scripts/isolated.sh node scripts/live-check/lookbookCheck.mjs sheet --originals a.jpg,b.jpg --results r1.png,r2.png --condition 조건A --out /tmp/sheet
// 하지 않는 것: 옷 영역 색차(ΔE). 옷 영역 분할이 필요한데 그 경로는 클라우드 로그인이 있어야 해서 뺐다.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const CSV_HEADER = ['조건', '파일', '포켓 모양', '절개선', '단추 수', '기장', '트림 위치', '인물 유지', '손·얼굴 이상', '포즈 중복', '쓸 수 있음'];

/** 보낼 총 장수가 --max-images 를 넘으면 시작 전에 던진다. 단계 중단이 있어도 최악(전부 보냄)을 기준으로 센다. */
export function checkBudget(steps, maxImages) {
  const total = steps.reduce((sum, n) => sum + n, 0);
  if (!Number.isInteger(maxImages) || maxImages < 1) throw new Error('MAX_IMAGES_REQUIRED: --live 에는 --max-images <n> 이 필요하다');
  if (total > maxImages) throw new Error(`MAX_IMAGES_EXCEEDED: 보낼 총 ${total}장이 --max-images ${maxImages} 를 넘는다`);
  return total;
}

/** requests: { step, ok, error?, ... } 한 줄이 요청 하나. 단계별 성공/실패 수와 처음 실패한 요청을 돌려준다. */
export function summarize(requests) {
  const perStep = new Map();
  for (const r of requests) {
    const row = perStep.get(r.step) ?? { step: r.step, ok: 0, failed: 0 };
    r.ok ? row.ok++ : row.failed++;
    perStep.set(r.step, row);
  }
  return { perStep: [...perStep.values()], firstFailure: requests.find(r => !r.ok) ?? null };
}

const stageOf = url => url.includes('file-base64-upload') ? 'upload' : url.endsWith('/createTask') ? 'create' : 'status';

/** 앱 포트가 쓰는 fetch 를 감싸 날 응답(단계, HTTP 상태, 본문 code·msg, 시간)을 남긴다. 헤더와 키는 기록하지 않는다. */
export function recordingFetch(base, log, context) {
  return async (url, init) => {
    const stage = stageOf(String(url)), started = Date.now();
    try {
      const response = await base(url, init);
      let body = null;
      try { body = JSON.parse(await response.clone().text()); } catch { /* 본문이 JSON 이 아니면 비워 둔다 */ }
      log({ type: 'http', ...context(), stage, httpStatus: response.status, code: body?.code ?? null, msg: typeof body?.msg === 'string' ? body.msg.slice(0, 200) : null, ms: Date.now() - started });
      return response;
    } catch (error) {
      log({ type: 'http', ...context(), stage, httpStatus: null, code: null, msg: `fetch threw ${error?.name ?? 'Error'}`, ms: Date.now() - started });
      throw error;
    }
  };
}

function option(argv, name) { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; }
const list = value => (value ?? '').split(',').map(s => s.trim()).filter(Boolean);

async function ramp(argv) {
  const steps = list(option(argv, 'steps') ?? '1,2,3,5,10').map(Number), live = argv.includes('--live'), ref = option(argv, 'ref');
  if (steps.some(n => !Number.isInteger(n) || n < 1)) throw new Error('--steps 는 1 이상의 정수 목록이다');
  const maxImages = option(argv, 'max-images') === undefined ? NaN : Number(option(argv, 'max-images'));
  const total = steps.reduce((sum, n) => sum + n, 0), stopOnFailure = !argv.includes('--continue');
  const out = option(argv, 'out') ?? join('output', 'live-check', `ramp-${new Date().toISOString().replace(/[:.]/g, '')}.jsonl`);
  if (!live) {
    console.log(`드라이런(아무것도 보내지 않는다). seedream-5-5 ${ref ? '이미지 편집(참조 1장, 업로드 포함)' : '텍스트→이미지'} 1:1 1K 요청을 단계별로 동시에 보낸다.`);
    console.log(`단계(동시 개수): ${steps.join(', ')} / 총 ${total}장(최악 기준) / 실패 시 ${stopOnFailure ? '다음 단계로 올라가지 않음' : '계속 올라감(--continue)'}`);
    console.log(`기록: ${out}  실제 호출: --live --max-images <n>${Number.isNaN(maxImages) ? '' : maxImages < total ? `  (지금 ${maxImages}는 총 ${total}장보다 작아 거절된다)` : ''}`);
    return;
  }
  checkBudget(steps, maxImages);
  const { loadKieDevelopmentKey } = await import('../../lib/kie/developmentKey.js');
  const { kieImagePort } = await import('../../lib/cloud/kieImagePort.js');
  const { imageRequest } = await import('../../cloud/quotes.js');
  const apiKey = await loadKieDevelopmentKey({ enabled: true, offline: false, production: false, host: '127.0.0.1' });
  if (!apiKey) throw new Error('KIE 개발 키가 없다(개발 키 파일 확인)');
  const refB64 = ref ? (await readFile(ref)).toString('base64') : null;
  const plan = await imageRequest({ kind: 'image', modelId: 'seedream-5-5', prompt: 'plain studio photo of a folded white t-shirt', size: 'fal:1:1:1K',
    quality: 'medium', format: 'png', images: refB64 ? [{ b64: refB64 }] : [] });
  await mkdir(join(out, '..'), { recursive: true });
  const rows = [], log = row => { rows.push(row); };
  const options = { startTimeoutSeconds: 300, lifecycleSeconds: 86400 };
  const requests = [];
  for (const step of steps) {
    // 요청마다 자기 context 가 필요하므로 요청별 포트를 만든다.
    const results = await Promise.all(Array.from({ length: step }, async (_, index) => {
      const context = () => ({ step, index }), started = Date.now();
      const port = kieImagePort({ apiKey, fetch: recordingFetch(fetch, log, context), download: async () => { throw new Error('download unused'); } });
      const signal = AbortSignal.timeout(120_000);
      const row = { type: 'request', step, index, ok: false };
      try {
        const ack = await port.submit({ ...plan, options, signal });
        row.ok = true;
        try { row.state = (await port.status(ack, signal)).state; } catch (error) { row.statusError = error?.code ?? error?.name; }
      } catch (error) { row.error = error?.code ?? error?.name; row.message = String(error?.message ?? '').slice(0, 200); }
      row.ms = Date.now() - started;
      return row;
    }));
    requests.push(...results);
    if (stopOnFailure && results.some(r => !r.ok)) break;
  }
  await writeFile(out, [...rows, ...requests].map(r => JSON.stringify(r)).join('\n') + '\n');
  const { perStep, firstFailure } = summarize(requests);
  console.log(`기록: ${out}`);
  for (const s of perStep) console.log(`동시 ${s.step}: 성공 ${s.ok} / 실패 ${s.failed}`);
  if (!firstFailure) return console.log('실패 없음');
  console.log(`처음 실패: 동시 ${firstFailure.step} 단계, 오류 ${firstFailure.error} (${firstFailure.message})`);
  for (const h of rows.filter(r => r.type === 'http' && r.step === firstFailure.step && r.index === firstFailure.index))
    console.log(`  날 응답: ${h.stage} HTTP ${h.httpStatus} code ${h.code} msg ${h.msg} ${h.ms}ms`);
}

const csvCell = v => /[",\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v;
const xml = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

async function sheet(argv) {
  const sharp = (await import('sharp')).default;
  const originals = list(option(argv, 'originals')), results = list(option(argv, 'results')), condition = option(argv, 'condition'), out = option(argv, 'out');
  if (!originals.length || !results.length || !condition || !out) throw new Error('--originals, --results, --condition, --out 이 모두 필요하다');
  const W = 300, H = 400, L = 28, columns = Math.min(4, results.length), rowsOfResults = Math.ceil(results.length / columns);
  const cell = async (path, label) => {
    const image = await sharp(path).rotate().resize(W, H, { fit: 'contain', background: '#ffffff' }).png().toBuffer();
    const text = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${L}"><text x="4" y="19" font-size="13" font-family="sans-serif">${xml(label)}</text></svg>`);
    return sharp({ create: { width: W, height: H + L, channels: 3, background: '#ffffff' } }).composite([{ input: image, top: 0, left: 0 }, { input: text, top: H, left: 0 }]).png().toBuffer();
  };
  const slot = (i, j) => ({ left: j * (W + 8), top: i * (H + L + 8) });
  const parts = [];
  for (const [i, path] of originals.entries()) parts.push({ input: await cell(path, `원본 ${basename(path)}`), ...slot(i, 0) });
  for (const [k, path] of results.entries()) parts.push({ input: await cell(path, `${condition} ${basename(path)}`), ...slot(Math.floor(k / columns), 1 + (k % columns)) });
  const rowCount = Math.max(originals.length, rowsOfResults);
  await mkdir(out, { recursive: true });
  const sheetPath = join(out, 'contact-sheet.png'), csvPath = join(out, 'scoring.csv');
  await sharp({ create: { width: (columns + 1) * (W + 8), height: rowCount * (H + L + 8), channels: 3, background: '#eeeeee' } }).composite(parts).png().toFile(sheetPath);
  const lines = [CSV_HEADER, ...results.map(p => [condition, basename(p), ...CSV_HEADER.slice(2).map(() => '')])];
  await writeFile(csvPath, lines.map(r => r.map(csvCell).join(',')).join('\n') + '\n');
  console.log(`컨택트 시트: ${sheetPath}\n채점 CSV: ${csvPath}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, ...rest] = process.argv.slice(2);
  const run = { ramp, sheet }[command];
  if (!run) { console.error('사용법: lookbookCheck.mjs ramp|sheet (머리 주석 참고)'); process.exit(2); }
  run(rest).catch(error => { console.error(error.message); process.exit(1); });
}
