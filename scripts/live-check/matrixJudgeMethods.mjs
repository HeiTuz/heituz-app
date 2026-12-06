// Judge methods of the live matrix.
// Each handler reads the measured `call` and pushes one gate: pass | fail | open (measured, not a pass) | unobserved (the server did
// not report it: "수용만(적용 미확인)") | note (recorded, no claim). Extra verdict words go into `call.extra`.
//
// Server contract these handlers read from the terminal job's meta (9절 5번 writes it; until then these gates stay "unobserved"):
//   meta.echo        object: render.{size,quality,background,output_format,usage}, planner.{model,reasoning.effort,usage...,web_search_call}, chat.model
//   meta.renderParts number of image parts of the render request (also read as meta.imageParts)
//   meta.plannerPrompts, meta.partialImageIndexes, cost_in_usd_ticks anywhere in meta
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { regionMeanDiff } from './matrixImage.mjs';
import { gradeWord, ratioVerdict, tierOf, requestScale } from './matrixGrade.mjs';
import { findField } from './matrixOutcome.mjs';
import { fixtureFile } from './matrixRequest.mjs';

export const gate = (call, method, state) => call.gates.push({ method, state });
export const getPath = (tree, path) => path.split('.').reduce((node, key) => (node && typeof node === 'object' ? node[key] : undefined), tree);
const SAME_SIDE = 0.01;

export function sizeInfo(image, k) {
  const s = Math.sqrt(image.width * image.height);
  return { w: image.width, h: image.height, r: image.width / image.height, s, sHat: s / k, longSide: Math.max(image.width, image.height), tier: tierOf(s / k) };
}

function ratioAndTier(call, expect, sizes) {
  const verdicts = sizes.map((size) => ratioVerdict(expect.ratio, size.w, size.h));
  call.measures.ratio = verdicts.map(({ R, r, e, word }) => ({ R, r, e, word }));
  const off = verdicts.find((verdict) => verdict.word !== 'pass');
  if (off) call.extra.add(off.word);
  let state = off ? 'open' : 'pass';
  const grade = expect.tier && sizes[0] ? gradeWord(expect.tier, sizes[0].sHat) : null;
  if (grade) call.extra.add(grade);
  if (grade === 'grade-down') state = expect.downIsFailure ? 'fail' : (state === 'pass' ? 'open' : state); // 2.2: a step down is no pass, a failure only where the row says so
  if (expect.pixelCap && sizes.some((size) => size.w * size.h > expect.pixelCap)) call.measures.overPixelCap = true;
  if (expect.ifRatio11 && Math.abs(sizes[0].r - 1) <= 0.02) call.extra.add(expect.ifRatio11); // B43: the field was ignored, the source's 1:1 won
  if (expect.ifTier1k && sizes[0].tier === '1k') call.extra.add(expect.ifTier1k);
  gate(call, 'pixel', state);
}

// A12: the answer is one of the official auto sizes (each side k times) when its ratio is within the tolerance of one of them.
function autoCandidates(call, expect, sizes) {
  const tolerance = expect.ratioTolerance ?? 0.02;
  const hit = expect.autoCandidates.find(([w, h]) => Math.abs(sizes[0].r / (w / h) - 1) <= tolerance);
  call.measures.autoCandidate = hit ?? null;
  if (!hit) call.extra.add('auto-outside-candidates');
  gate(call, 'pixel', hit ? 'pass' : 'open');
}

// B20: 1.5k counts as a step of its own when its size lies between the measured 1k and 2k results.
function betweenRows(call, expect, sizes) {
  const [low, high] = expect.between.map((id) => call.store.sideOf(id));
  if (low === null || high === null) return gate(call, 'pixel', 'unobserved');
  const s = sizes[0].s;
  call.measures.between = { low, high, s };
  if (Math.abs(s / low - 1) <= SAME_SIDE) call.extra.add(`same-as-${expect.between[0]}`);
  else if (Math.abs(s / high - 1) <= SAME_SIDE) call.extra.add(`same-as-${expect.between[1]}`);
  else if (s > low && s < high) return gate(call, 'pixel', 'pass');
  return gate(call, 'pixel', 'open');
}

export function pixelHandler(call) {
  const expect = call.expect;
  const sizes = call.images.map((image) => sizeInfo(image, call.k));
  call.measures.images = sizes;
  call.measures.requestScale = sizes.map(size => requestScale(call.row, size.w, size.h));
  if (!sizes.length) return gate(call, 'pixel', 'unobserved');
  if (expect.ratio) return ratioAndTier(call, expect, sizes);
  if (Array.isArray(expect.autoCandidates)) return autoCandidates(call, expect, sizes);
  if (expect.between) return betweenRows(call, expect, sizes);
  return gate(call, 'pixel', 'note'); // A24, B15: the actual size is the finding
}

export function signatureHandler(call) {
  const got = call.images[0]?.signature ?? null;
  call.measures.signature = got;
  gate(call, 'signature', got === call.expect.signature ? 'pass' : 'fail');
}

export function alphaHandler(call) {
  const image = call.images[0];
  call.measures.alpha = image ? { hasAlpha: image.hasAlpha, share: image.alphaShare, state: image.alphaState } : null;
  if (!image) return gate(call, 'alpha', 'unobserved');
  call.extra.add(`alpha-${image.alphaState}`);
  const want = call.expect.alpha === 'transparent' ? 'transparent' : 'opaque';
  if (image.alphaState === 'partial') return gate(call, 'alpha', 'open'); // between 0 and 5% transparent: the spec defines neither pass nor fail
  return gate(call, 'alpha', image.alphaState === want ? 'pass' : 'fail');
}

export function redHandler(call) {
  const image = call.images[0];
  call.measures.colors = image ? { red: image.red, blue: image.blue } : null;
  if (!image) return gate(call, 'red', 'unobserved');
  return gate(call, 'red', image.red > image.blue ? 'pass' : 'fail');
}

export async function regionHandler(call) {
  const max = call.expect.regionMeanDiffMax;
  const [sourceName, maskName] = call.row.fixtures ?? [];
  const [source, mask] = await Promise.all([sourceName, maskName].map((name) => readFile(join(call.fixturesDir, fixtureFile(name)))));
  const diff = await regionMeanDiff(call.files[0].bytes, source, mask);
  call.measures.region = diff;
  if (typeof max !== 'number') return gate(call, 'region', 'note');
  if (!diff) return gate(call, 'region', 'unobserved');
  return gate(call, 'region', diff.mean <= max ? 'pass' : 'fail');
}

export function countHandler(call) {
  const count = Array.isArray(call.meta.filenames) ? call.meta.filenames.length : call.meta.imageCount ?? call.files.length;
  call.measures.count = count;
  gate(call, 'count', count === call.expect.count ? 'pass' : 'fail');
}

function numberFrom(meta, keys) {
  for (const key of keys) {
    const value = findField(meta, key);
    if (typeof value === 'number') return value;
  }
  return null;
}

export function partsHandler(call) {
  const parts = numberFrom(call.meta, ['renderParts', 'imageParts']);
  call.measures.parts = parts;
  if (parts === null) return gate(call, 'parts', 'unobserved');
  return gate(call, 'parts', parts === call.expect.parts ? 'pass' : 'fail');
}

export function logHandler(call) {
  const prompts = numberFrom(call.meta, ['plannerPrompts']);
  call.measures.plannerPrompts = prompts;
  const checks = [];
  const wanted = call.expect.plannerPrompts ?? call.expect.plannerLogs;
  if (typeof wanted === 'number') checks.push(prompts === null ? 'unobserved' : prompts === wanted ? 'pass' : 'fail');
  for (const key of ['payloadHasQuality', 'promptPrefixes']) {
    if (!Object.hasOwn(call.expect, key)) continue;
    const seen = findField(call.meta, key);
    call.measures[key] = seen ?? null;
    checks.push(seen === undefined || seen === null ? 'unobserved'
      : JSON.stringify(seen) === JSON.stringify(call.expect[key]) ? 'pass' : 'fail');
  }
  const state = checks.includes('fail') ? 'fail' : !checks.length || checks.includes('unobserved') ? 'unobserved' : 'pass';
  return gate(call, 'log', state);
}

export function sseHandler(call) {
  const seen = findField(call.meta, 'partialImageIndexes');
  call.measures.partialImageIndexes = seen ?? null;
  if (!Array.isArray(seen)) return gate(call, 'sse', 'unobserved');
  return gate(call, 'sse', JSON.stringify(seen) === JSON.stringify(call.expect.partialImageIndexes) ? 'pass' : 'open');
}

// What the app sent, for an echo the row does not spell out: the upstream's answer should repeat it.
const REQUESTED = {
  'planner.model': (body) => body.model,
  'planner.reasoning.effort': (body) => body.reasoningEffort,
  'render.quality': (body) => body.quality,
  'render.output_format': (body) => body.format,
  'render.background': (body) => (body.backgroundPreset === 'transparent' ? 'transparent' : undefined),
};

function echoMatches(value, want) {
  const atLeast = /^>=(\d+)$/.exec(String(want));
  if (!atLeast) return String(value) === String(want);
  return (Array.isArray(value) ? value.length : Number(value)) >= Number(atLeast[1]);
}

// explicit (the row's expect) | requested (the body) | recorded (nothing to compare with)
function echoCheck(call, path, value) {
  if (call.expect[path] !== undefined) return echoMatches(value, call.expect[path]) ? 'ok' : 'fail';
  const want = REQUESTED[path]?.(call.row.body ?? {});
  if (want === undefined) return 'recorded';
  return echoMatches(value, want) ? 'ok' : 'open';
}

export function echoHandler(call) {
  const paths = call.row.judge.echo ?? [];
  const values = Object.fromEntries(paths.map((path) => [path, getPath(call.meta.echo, path)]));
  call.measures.echo = values;
  if (!paths.length || Object.values(values).some((value) => value === undefined)) return gate(call, 'echo', 'unobserved');
  const checks = paths.map((path) => echoCheck(call, path, values[path]));
  if (checks.includes('open')) call.extra.add('echo-mismatch');
  if (checks.includes('fail')) return gate(call, 'echo', 'fail');
  if (checks.includes('open')) return gate(call, 'echo', 'open');
  return gate(call, 'echo', checks.includes('ok') ? 'pass' : 'note');
}

/** Numbers that are only recorded (usage, ticks, bytes, elapsed, saved, comparisons): they decide no verdict word. */
export function recordMeasures(call) {
  const { meta, files, expect } = call;
  call.measures.usage = meta.usage ?? getPath(meta.echo, 'render.usage') ?? findField(meta, 'usage') ?? null;
  call.measures.renderUsage = getPath(meta.echo, 'render.usage') ?? null;
  call.measures.plannerUsage = getPath(meta.echo, 'planner.usage') ?? getPath(meta.echo, 'chat.usage') ?? null;
  call.measures.ticks = findField(meta, 'cost_in_usd_ticks') ?? null;
  call.measures.bytes = files.reduce((sum, file) => sum + file.bytes.length, 0);
  call.measures.elapsedMs = call.durationMs ?? null;
  call.measures.saved = files.length;
  call.measures.colorBins = call.images[0]?.colorBins ?? call.frameBins ?? null;
  const compare = Object.entries(expect).filter(([key]) => /^compare.*To$/.test(key));
  if (compare.length) call.measures.compare = Object.fromEntries(compare);
}

export const IMAGE_HANDLERS = {
  pixel: pixelHandler, signature: signatureHandler, alpha: alphaHandler, red: redHandler, region: regionHandler, count: countHandler,
  parts: partsHandler, log: logHandler, sse: sseHandler, echo: echoHandler,
};
