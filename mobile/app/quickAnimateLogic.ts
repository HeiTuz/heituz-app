import type { CloudQuickAnimateInput } from "../../shared/cloud/jobs";
import { translate, type AppLocale } from "./i18nCore";

/** 퀵 애니메이트(Grok Imagine 1.5 · 6초 · 720p) 상품 문구와 순수 상태. 화면과 서버 호출은 다른 파일이 맡는다. */
export const QUICK_ANIMATE_CREDITS = 4;
export const QUICK_ANIMATE_BADGE = "QUICK ANIMATE · 6초 · 720p";
export const QUICK_ANIMATE_SPEC = "6초 · 720p · 오디오 포함";
export const QUICK_ANIMATE_BUTTON = `${QUICK_ANIMATE_CREDITS} 크레딧으로 퀵 애니메이트 만들기`;
export const QUICK_ANIMATE_NOTICE = "만들기를 누르면 이 사진이 서버로 전송돼요. 누르기 전에는 전송하거나 차감하지 않아요.";
export const QUICK_ANIMATE_NO_PLAYER = "이 기기에서는 영상을 바로 재생할 수 없어요. 저장하거나 공유해서 볼 수 있어요.";

export function buildQuickAnimateInput(b64: string): CloudQuickAnimateInput {
  return { kind: "video", modelId: "grok-imagine-lite", preset: "quick-animate", durationSeconds: 6, resolution: "720p",
    images: [{ b64 }] };
}

/** MP4 컨테이너는 4..8바이트가 'ftyp'이다. */
export function isMp4(bytes: ArrayLike<number>): boolean {
  return bytes.length >= 12 && [0x66, 0x74, 0x79, 0x70].every((value, index) => bytes[4 + index] === value);
}

export const isVideoPath = (path: string) => /\.mp4$/i.test(path.split("?")[0]);

/** 영상 파일은 사진 JPEG 변환을 거치지 않고 그대로 넘긴다. */
export async function consumeMedia(
  path: string, photo: (path: string) => Promise<boolean>, raw: (path: string) => Promise<boolean>,
): Promise<boolean> {
  return isVideoPath(path) ? raw(path) : photo(path);
}

function hash(text: string): string {
  let value = 2166136261;
  for (let index = 0; index < text.length; index += 1) value = Math.imul(value ^ text.charCodeAt(index), 16777619) >>> 0;
  return value.toString(36);
}

/** 서버 clientAttemptId 규칙(영문·숫자·_-, 128자 이하)에 맞는, 작업·시도 번호별 고정 값. */
export function quickAttemptId(itemId: string, attemptNo: number): string {
  const safe = itemId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 60);
  return `qa-${safe}-${hash(itemId)}-${attemptNo}`;
}

export type QuickQuote = { credits: number; before: number; quoteId: string; attempt: string; input: unknown };
export type QuickJob =
  | { phase: "quoting" }
  | { phase: "ready"; quote: QuickQuote }
  | { phase: "running"; quote: QuickQuote | null }
  | { phase: "failed"; error: string; quote: QuickQuote | null; kind: "quote" | "run"; keepAttempt: boolean };
export type QuickJobs = Readonly<Record<string, QuickJob>>;

export type QuickEvent =
  | { type: "quoting"; itemId: string }
  | { type: "ready"; itemId: string; quote: QuickQuote }
  | { type: "running"; itemId: string; quote: QuickQuote | null }
  | { type: "failed"; itemId: string; error: string; kind: "quote" | "run"; keepAttempt: boolean }
  | { type: "done"; itemId: string };

export function quickJobsReducer(jobs: QuickJobs, event: QuickEvent): QuickJobs {
  const current = jobs[event.itemId];
  if (event.type === "done") {
    return Object.fromEntries(Object.entries(jobs).filter(([id]) => id !== event.itemId));
  }
  if (event.type === "quoting") return current?.phase === "running" ? jobs : { ...jobs, [event.itemId]: { phase: "quoting" } };
  if (event.type === "ready") return { ...jobs, [event.itemId]: { phase: "ready", quote: event.quote } };
  if (event.type === "running") return { ...jobs, [event.itemId]: { phase: "running", quote: event.quote } };
  const quote = current && current.phase !== "quoting" ? current.quote : null;
  return { ...jobs, [event.itemId]: { phase: "failed", error: event.error, kind: event.kind, keepAttempt: event.keepAttempt, quote } };
}

/** 열 때 자동으로 견적(무료)을 받아야 하는가. 이미 진행·견적·재확인 대기 중이면 아니다. */
export function shouldAutoQuote(job: QuickJob | undefined, hasVideo: boolean): boolean {
  return !hasVideo && job === undefined;
}

/** 버튼을 눌렀을 때 실제로 서버에 제출해도 되는가. 견적이 있고 진행 중이 아닐 때만이다. */
export function canStartQuick(job: QuickJob | undefined, available: number): boolean {
  if (job?.phase === "ready") return available >= job.quote.credits;
  return job?.phase === "failed" && job.keepAttempt;
}

export function quickButtonLabel(job: QuickJob | undefined, locale?: AppLocale): string {
  if (locale) {
    if (job?.phase === "running") return translate(locale, "quick.runningBtn");
    if (job?.phase === "failed" && job.keepAttempt) return translate(locale, "quick.recheckBtn");
    return translate(locale, "quick.createBtn", { credits: QUICK_ANIMATE_CREDITS });
  }
  if (job?.phase === "running") return "만드는 중이에요";
  if (job?.phase === "failed" && job.keepAttempt) return "같은 작업 다시 확인하기 (추가 차감 없음)";
  return QUICK_ANIMATE_BUTTON;
}

export type PendingAttempts = Readonly<Record<string, string>>;
export function parsePending(text: string): PendingAttempts {
  try {
    const value: unknown = JSON.parse(text);
    if (value === null || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(entry[1])));
  } catch { return {}; }
}
