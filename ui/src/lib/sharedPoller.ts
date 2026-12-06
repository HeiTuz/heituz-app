import { getLanAuthEpoch, isLanSessionLocked, LAN_AUTH_REQUIRED_EVENT } from "./lanSession";

/**
 * The longest wait between two reads after failures: a server that stays down is asked about twice a minute at most, and one that
 * comes back is shown as back within this long (sooner when the window gets focus or the network returns, see `RECOVERY_EVENTS`).
 */
export const POLL_BACKOFF_CAP_MS = 30_000;

/** Window events that say the server may be reachable again; after a failed read they cut the wait short. */
const RECOVERY_EVENTS = ["focus", "online"] as const;

/** The wait after the `failures`-th failed read in a row: the base, doubled for every failure after the first, up to the cap. */
export function backoffDelay(base: number, failures: number, cap: number = POLL_BACKOFF_CAP_MS): number {
  if (failures <= 1) return Math.min(base, cap);
  return Math.min(base * 2 ** (failures - 1), cap);
}

export interface PollSnapshot<T> {
  readonly data: T | null;
  /** The last read failed with this; cleared by the next good read. `data` keeps the last good value unless `onError` replaced it. */
  readonly error: Error | null;
}

export interface PollTimers {
  set(run: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export interface SharedPollerOptions<T> {
  /** One read of the status. It must reject when the server did not answer well, so the poller can back off. */
  readonly read: () => Promise<T>;
  /** Milliseconds to the next read after a good one; null stops reading until a refresh or a new subscriber. */
  readonly after: (data: T) => number | null;
  /** The wait after the first failed read; it doubles for each failure in a row (see `backoffDelay`). */
  readonly retryBase: number;
  /** What `data` becomes when a read fails; by default the last good value stays. */
  readonly onError?: (error: Error, last: T | null) => T | null;
  /** Window events that ask for a read right away while someone is subscribed. */
  readonly refreshOn?: readonly string[];
  readonly timers?: PollTimers;
}

export interface SharedPoller<T> {
  subscribe(listener: () => void): () => void;
  getSnapshot(): PollSnapshot<T>;
  /** Reads now. A read already running is not duplicated; a refresh that arrives during one gets one more read after it. */
  refresh(): Promise<void>;
}

const BROWSER_TIMERS: PollTimers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * One status read shared by everything that shows it. Each screen used to start its own timer for the same endpoint, so a page
 * with several of them asked the server the same question at the same moment, over and over. Here the reads run while at least
 * one component is subscribed, never overlap, and wait longer after each failure in a row instead of asking again at the same pace.
 */
class StatusPoller<T> implements SharedPoller<T> {
  private readonly options: SharedPollerOptions<T>;
  private readonly timers: PollTimers;
  private readonly listeners = new Set<() => void>();
  private snapshot: PollSnapshot<T> = { data: null, error: null };
  private timer: unknown = null;
  private running: Promise<void> | null = null;
  private again = false;
  private failures = 0;

  constructor(options: SharedPollerOptions<T>) {
    this.options = options;
    this.timers = options.timers ?? BROWSER_TIMERS;
  }

  readonly getSnapshot = (): PollSnapshot<T> => this.snapshot;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) {
      this.attach();
      if (!this.running) void this.refresh();
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) this.detach();
    };
  };

  readonly refresh = (): Promise<void> => {
    if (isLanSessionLocked()) return Promise.resolve();
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      do {
        this.again = false;
        this.clearTimer();
        await this.readOnce();
      } while (this.again);
    })().finally(() => { this.running = null; });
    return this.running;
  };

  private publish(next: PollSnapshot<T>): void {
    this.snapshot = next;
    for (const listener of [...this.listeners]) listener();
  }

  private clearTimer(): void {
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
  }

  private schedule(delay: number | null): void {
    this.clearTimer();
    if (delay === null || this.listeners.size === 0 || isLanSessionLocked()) return;
    this.timer = this.timers.set(() => { this.timer = null; void this.refresh(); }, delay);
  }

  private async readOnce(): Promise<void> {
    const epoch = getLanAuthEpoch();
    try {
      const data = await this.options.read();
      if (epoch !== getLanAuthEpoch()) return;
      this.failures = 0;
      this.publish({ data, error: null });
      this.schedule(this.options.after(data));
    } catch (cause) {
      if (epoch !== getLanAuthEpoch()) return;
      this.failures += 1;
      const error = cause instanceof Error ? cause : new Error(String(cause));
      const last = this.snapshot.data;
      this.publish({ data: this.options.onError ? this.options.onError(error, last) : last, error });
      this.schedule(backoffDelay(this.options.retryBase, this.failures));
    }
  }

  private readonly onRefreshEvent = (): void => { void this.refresh(); };
  private readonly onLocked = (): void => this.clearTimer();
  /** A failure waits out its backoff, but a window that just got focus or the network back reads now. A good status is left alone. */
  private readonly onRecovery = (): void => { if (this.snapshot.error) void this.refresh(); };

  private attach(): void {
    if (typeof window === "undefined") return;
    window.addEventListener(LAN_AUTH_REQUIRED_EVENT, this.onLocked);
    for (const name of RECOVERY_EVENTS) window.addEventListener(name, this.onRecovery);
    for (const name of this.options.refreshOn ?? []) window.addEventListener(name, this.onRefreshEvent);
  }

  private detach(): void {
    this.clearTimer();
    if (typeof window === "undefined") return;
    window.removeEventListener(LAN_AUTH_REQUIRED_EVENT, this.onLocked);
    for (const name of RECOVERY_EVENTS) window.removeEventListener(name, this.onRecovery);
    for (const name of this.options.refreshOn ?? []) window.removeEventListener(name, this.onRefreshEvent);
  }
}

export function createSharedPoller<T>(options: SharedPollerOptions<T>): SharedPoller<T> {
  return new StatusPoller(options);
}
