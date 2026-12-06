import { FeedFetchError } from "./presetFeedTransport";

/** One cover download's place in the line. Urgent means a card on screen waits for it; the rest are warm-ups. */
export interface CoverTicket {
  urgent: boolean;
}

export interface CoverLimits {
  /** Downloads running at once. */
  readonly total: number;
  /** Most of those that may be warm-ups, so a card that appears meets a free slot soon. */
  readonly idle: number;
}

export const COVER_LIMITS: CoverLimits = { total: 4, idle: 2 };

/** Index of the waiting ticket that may start now, or -1. Urgent ones go first, then warm-ups, each in arrival order. */
export function pickNext(waiting: readonly CoverTicket[], running: readonly CoverTicket[], limits: CoverLimits): number {
  if (running.length >= limits.total) return -1;
  const urgent = waiting.findIndex((ticket) => ticket.urgent);
  if (urgent >= 0) return urgent;
  const idleRunning = running.filter((ticket) => !ticket.urgent).length;
  return waiting.length > 0 && idleRunning < limits.idle ? 0 : -1;
}

interface Waiter {
  readonly ticket: CoverTicket;
  readonly start: () => void;
}

export function createCoverLimiter(limits: CoverLimits = COVER_LIMITS) {
  const waiting: Waiter[] = [];
  const running = new Set<CoverTicket>();
  const pump = () => {
    for (;;) {
      const index = pickNext(waiting.map((waiter) => waiter.ticket), [...running], limits);
      if (index < 0) return;
      const [waiter] = waiting.splice(index, 1);
      running.add(waiter.ticket);
      waiter.start();
    }
  };
  return {
    /** Resolves with a release function once a slot is free; rejects "aborted" if the signal stops first. Call release in a finally. */
    acquire(ticket: CoverTicket, signal: AbortSignal): Promise<() => void> {
      return new Promise((resolve, reject) => {
        const stopped = () => new FeedFetchError("aborted", "stopped while waiting for a slot");
        if (signal.aborted) return reject(stopped());
        const release = () => { if (running.delete(ticket)) pump(); };
        const onAbort = () => {
          const index = waiting.indexOf(waiter);
          if (index >= 0) { waiting.splice(index, 1); reject(stopped()); }
        };
        const waiter: Waiter = { ticket, start: () => { signal.removeEventListener("abort", onAbort); resolve(release); } };
        signal.addEventListener("abort", onAbort, { once: true });
        waiting.push(waiter);
        pump();
      });
    },
    /** A card now waits for this download. */
    promote(ticket: CoverTicket): void {
      ticket.urgent = true;
      pump();
    },
  };
}

export type CoverLimiter = ReturnType<typeof createCoverLimiter>;
