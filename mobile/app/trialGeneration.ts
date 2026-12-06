/** UX-8 생성 대기. 경과 초는 시작 시각과의 차이만 쓰고, 완료는 한 번만 표시한다. */
import { translate, type AppLocale, type TranslationKey } from "./i18nCore";

export const generationWaitHint = "다른 탭을 둘러봐도 계속 만들어요. 끝나면 라이브러리에 들어와요.";
export const generationSlowHint = "생각보다 오래 걸리고 있어요. 끝나면 라이브러리에 들어와요.";

export type TrialGeneration = {
  startedAt: number;
  dueAt: number;
  completed: boolean;
};

export function generationDelayMs(slowFlag: string | undefined): number {
  return slowFlag === "1" ? 70_000 : 6_000;
}

export function beginGeneration(now: number, delayMs: number): TrialGeneration {
  return { startedAt: now, dueAt: now + delayMs, completed: false };
}

export function generationProgress(run: TrialGeneration, now: number): {
  elapsedSeconds: number;
  waitHint: string;
  complete: boolean;
} {
  const elapsedSeconds = Math.max(0, Math.floor((now - run.startedAt) / 1000));
  return {
    elapsedSeconds,
    waitHint: elapsedSeconds > 60 ? generationSlowHint : generationWaitHint,
    complete: !run.completed && now >= run.dueAt,
  };
}

export function markGenerationCompleted(run: TrialGeneration): TrialGeneration {
  return run.completed ? run : { ...run, completed: true };
}

export const generationOutputError = "결과를 만들지 못했어요. 차감은 되돌렸어요.";

const GENERATION_TEXT_KEYS: Readonly<Record<string, TranslationKey>> = {
  [generationWaitHint]: "quote.waitHint",
  [generationSlowHint]: "quote.slowHint",
  [generationOutputError]: "quote.outputFailed",
};

/** 상태에 담긴 안내 문구(한국어 상수)를 화면 언어로 바꾼다. 모르는 문구는 그대로 둔다. */
export function generationText(text: string, locale: AppLocale): string {
  const key = GENERATION_TEXT_KEYS[text];
  return key ? translate(locale, key) : text;
}

/** 완료된 생성은 새 effect가 같은 출력 작업을 이어받고, 이미 반영했으면 다시 시작하지 않는다. */
export function outputFollowup(completed: boolean, applied: boolean, hasTask: boolean): "start" | "reattach" | "done" {
  if (applied) return "done";
  if (!completed) return "start";
  return hasTask ? "reattach" : "done";
}
