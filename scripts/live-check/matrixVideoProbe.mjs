// Video judge of the live matrix: ffprobe numbers against a row's expectation.
// ffprobe is optional: without it the caller records "영상 판정 보류" (LIVE_CHECK_TOOL_MISSING) and decides nothing on a guess.
// ffmpeg (a frame for the colour bins) is a reference-only extra.
import { spawn } from 'node:child_process';

const DURATION_TOLERANCE_SEC = 0.5;
const ASPECT_TOLERANCE = 0.02;
const SHORT_SIDE_TOLERANCE = 0.05;
const RATIO_21_9 = 21 / 9;

function run(bin, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const out = [];
    const err = [];
    child.stdout.on('data', (chunk) => out.push(chunk));
    child.stderr.on('data', (chunk) => err.push(chunk));
    child.on('error', (error) => reject(error?.code === 'ENOENT' ? Object.assign(Error(`LIVE_CHECK_TOOL_MISSING: ${bin}`), { code: 'LIVE_CHECK_TOOL_MISSING' }) : error));
    child.on('close', (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(Error(`${bin} exited ${code}: ${Buffer.concat(err).toString('utf8').slice(0, 300)}`))));
  });
}

/** width, height, duration (seconds), codec and audio presence of a video file. */
export async function probeVideoFile(path) {
  const raw = await run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', path]);
  const info = JSON.parse(raw.toString('utf8'));
  const video = (info.streams ?? []).find((stream) => stream.codec_type === 'video');
  if (!video) throw Error('LIVE_CHECK_VIDEO_STREAM_MISSING');
  const duration = Number(info.format?.duration ?? video.duration);
  return {
    width: video.width, height: video.height, duration: Number.isFinite(duration) ? duration : null, codec: video.codec_name ?? null,
    hasAudio: (info.streams ?? []).some((stream) => stream.codec_type === 'audio'),
  };
}

/** One PNG frame at `second`, for the reference colour bins. */
export const grabFrame = (path, second) => run('ffmpeg', ['-v', 'error', '-ss', String(second), '-i', path, '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'png', 'pipe:1']);

/** "16:9", "21:9(필드 추종)" -> 16/9, 21/9; null when no ratio leads the text. */
export function aspectOf(text) {
  const match = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)/.exec(String(text ?? ''));
  return match ? Number(match[1]) / Number(match[2]) : null;
}

const within = (value, target, tolerance) => Math.abs(value / target - 1) <= tolerance + 1e-9;

/**
 * Compares probe numbers with a row's `expect` (aspect | aspectOneOf, durationSec, shortSide). Only the checks the row names run.
 * @returns {{ checks: Record<string, boolean>, words: string[], ok: boolean }} words: ratio-21-9 when the result is 21:9, plus video-*-mismatch
 */
export function judgeVideo(expect, info) {
  const ratio = info.width / info.height;
  const checks = {};
  const aspects = (expect.aspectOneOf ?? (expect.aspect ? [expect.aspect] : [])).map(aspectOf).filter((value) => value !== null);
  if (aspects.length) checks.aspect = aspects.some((target) => within(ratio, target, ASPECT_TOLERANCE));
  if (typeof expect.durationSec === 'number') checks.duration = info.duration !== null && Math.abs(info.duration - expect.durationSec) <= DURATION_TOLERANCE_SEC;
  if (typeof expect.shortSide === 'number') checks.shortSide = within(Math.min(info.width, info.height), expect.shortSide, SHORT_SIDE_TOLERANCE);
  const words = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => `video-${name}-mismatch`);
  if (within(ratio, RATIO_21_9, ASPECT_TOLERANCE)) words.push('ratio-21-9');
  return { checks, words, ok: Object.values(checks).every(Boolean) };
}
