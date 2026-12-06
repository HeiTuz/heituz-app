import { useRef, useState } from 'react';
import type { FlowAction, WorkItem } from './firstFlow';
import {
  generateQuickAnimate, LocalJobEnded, quoteQuickAnimate, resumeQuickAnimate, type CloudSession, type LocalQuote,
} from './localCloud';
import { readQuickPending, writeQuickPending } from './previewFiles';
import {
  canStartQuick, quickAttemptId, quickJobsReducer, shouldAutoQuote, type QuickEvent, type QuickJobs,
} from './quickAnimateLogic';

type Done = Awaited<ReturnType<typeof generateQuickAnimate>>;
type Live = { session: CloudSession | null; onBalance: (available: number) => void; dispatch: (action: FlowAction) => void };
type Ctx = {
  live: { current: Live }; jobs: { current: QuickJobs }; emit: (event: QuickEvent) => void;
  selections: Record<string, LocalQuote>; attempts: Record<string, number>;
};

function setPending(itemId: string, attempt: string | null) {
  try {
    const next = Object.fromEntries(Object.entries(readQuickPending()).filter(([id]) => id !== itemId));
    writeQuickPending(attempt ? { ...next, [itemId]: attempt } : next);
  } catch { /* 기록하지 못해도 이번 실행은 계속한다. */ }
}

function finish(ctx: Ctx, itemId: string, done: Done) {
  setPending(itemId, null);
  delete ctx.selections[itemId];
  ctx.live.current.dispatch({ type: 'saveQuickAnimate', itemId, videoPath: done.videoPath, receipt: done.receipt });
  ctx.live.current.onBalance(done.receipt.balanceAfter);
  ctx.emit({ type: 'done', itemId });
}

function fail(ctx: Ctx, itemId: string, error: unknown, kind: 'quote' | 'run') {
  const ended = error instanceof LocalJobEnded;
  if (ended) {
    setPending(itemId, null);
    ctx.attempts[itemId] = (ctx.attempts[itemId] ?? 0) + 1;
  }
  const message = error instanceof Error ? error.message : '';
  ctx.emit({ type: 'failed', itemId, kind, keepAttempt: kind === 'run' && !ended, error: message });
}

async function run(ctx: Ctx, itemId: string, task: () => Promise<Done | null>) {
  try {
    const done = await task();
    if (done) return finish(ctx, itemId, done);
    setPending(itemId, null);
    ctx.emit({ type: 'done', itemId });
  } catch (error) { fail(ctx, itemId, error, 'run'); }
}

async function quote(ctx: Ctx, item: WorkItem) {
  const active = ctx.live.current.session;
  if (!active || !shouldAutoQuote(ctx.jobs.current[item.id], Boolean(item.videoPath))) return;
  ctx.emit({ type: 'quoting', itemId: item.id });
  const pending = readQuickPending()[item.id];
  try {
    if (pending) {
      ctx.emit({ type: 'running', itemId: item.id, quote: null });
      const resumed = await resumeQuickAnimate(active.token, pending);
      if (resumed) return finish(ctx, item.id, resumed);
      setPending(item.id, null);
    }
    const base = await quoteQuickAnimate(active.token, item.path);
    const selected = { ...base, attempt: quickAttemptId(item.id, ctx.attempts[item.id] ?? 0) };
    ctx.selections[item.id] = selected;
    ctx.emit({ type: 'ready', itemId: item.id, quote: { credits: selected.quote.chargeCredits, before: selected.before,
      quoteId: selected.quote.quoteId, attempt: selected.attempt, input: null } });
  } catch (error) { fail(ctx, item.id, error, pending ? 'run' : 'quote'); }
}

function start(ctx: Ctx, item: WorkItem) {
  const active = ctx.live.current.session;
  const job = ctx.jobs.current[item.id];
  if (!active || !canStartQuick(job, active.available)) return;
  const selected = ctx.selections[item.id];
  ctx.emit({ type: 'running', itemId: item.id, quote: job?.phase === 'ready' ? job.quote : null });
  if (selected) {
    setPending(item.id, selected.attempt);
    void run(ctx, item.id, () => generateQuickAnimate(active.token, selected));
    return;
  }
  const attempt = readQuickPending()[item.id];
  if (!attempt) return ctx.emit({ type: 'done', itemId: item.id });
  void run(ctx, item.id, () => resumeQuickAnimate(active.token, attempt));
}

function retry(ctx: Ctx, item: WorkItem) {
  const job = ctx.jobs.current[item.id];
  if (job?.phase !== 'failed' || job.keepAttempt) return;
  ctx.emit({ type: 'done', itemId: item.id });
  void quote(ctx, item);
}

/**
 * 워크스페이스 단위 퀵 애니메이트 작업 상태. 결과 화면을 나가도 진행 중인 작업은 계속되고,
 * 같은 사진은 같은 clientAttemptId로 제출되어 다시 열어도 새로 차감하지 않는다.
 */
export function useQuickAnimateJobs(session: CloudSession | null, onBalance: Live['onBalance'], dispatch: Live['dispatch']) {
  const [jobs, setJobs] = useState<QuickJobs>({});
  const jobsRef = useRef<QuickJobs>({});
  const live = useRef<Live>({ session, onBalance, dispatch });
  live.current = { session, onBalance, dispatch };
  const ctx = useRef<Ctx | null>(null);
  ctx.current ??= {
    live, jobs: jobsRef, selections: {}, attempts: {},
    emit: (event) => { jobsRef.current = quickJobsReducer(jobsRef.current, event); setJobs(jobsRef.current); },
  };
  const current = ctx.current;
  return {
    jobs, quote: (item: WorkItem) => quote(current, item), start: (item: WorkItem) => start(current, item),
    retry: (item: WorkItem) => retry(current, item),
  };
}
