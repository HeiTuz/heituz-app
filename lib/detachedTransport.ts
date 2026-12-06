/**
 * S11: what a user's cancel may cut once an image request is on the wire.
 *
 * Until its POST goes out, a classic job obeys the cancel at every step (preparation, the planner, the cooldown check, the wait for
 * the account). From the POST on, the cancel no longer reaches the transport: the request is received until its own deadline, so an
 * image the provider already generated (and billed) is stored instead of dropped. The transports mark that moment with `beginPost()`;
 * the OAuth signal chain (oauthJobDeadline.ts) and the Grok transport (grokImageCore.ts) read the mark.
 *
 * Only a signal registered with `attachCancelTether` behaves so. Every other caller keeps the old rule (a cancel ends its fetch).
 *
 * A request still being received after its job was canceled is a "tail". The tail counts against the concurrent job limit
 * (inflight.ts), so a canceled job does not free upstream capacity it is still using.
 */

const tethers = new WeakMap<AbortSignal, CancelTether>();

export class CancelTether {
  private posts = 0;
  private readonly idle: Array<() => void> = [];
  constructor(readonly userSignal: AbortSignal, private readonly root: CancelTether | null = null) {}

  /** A request is on the wire (or its answer is being read) under this tether: a cancel must not cut it. */
  get detached(): boolean {
    return this.posts > 0;
  }

  /** Runs `then` once no request of this tether is on the wire (at once when none is). */
  whenIdle(then: () => void): void {
    if (this.posts === 0) then();
    else this.idle.push(then);
  }

  /** Marks one request as sent. Null when the user already canceled: nothing may be sent. Call the result once its answer is in hand. */
  beginPost(): (() => void) | null {
    return this.userSignal.aborted ? null : this.hold();
  }

  /** Keeps the cancel off work that finishes an answer already received (the download of an image the provider billed). */
  hold(): () => void {
    this.posts++;
    const rootEnd = this.root?.hold();
    let open = true;
    return () => {
      if (!open) return;
      open = false;
      this.posts--;
      rootEnd?.();
      if (this.posts === 0) for (const then of this.idle.splice(0)) then();
    };
  }

  /** The tether of one link of the chain (one attempt's job deadline): it counts that link's requests apart, and the job's total too. */
  link(): CancelTether {
    return new CancelTether(this.userSignal, this.root ?? this);
  }
}

/** Registers a job's cancel signal. Idempotent. */
export function attachCancelTether(signal: AbortSignal): CancelTether {
  let tether = tethers.get(signal);
  if (!tether) {
    tether = new CancelTether(signal);
    tethers.set(signal, tether);
  }
  return tether;
}

export function tetherOf(signal: AbortSignal | null | undefined): CancelTether | undefined {
  return signal ? tethers.get(signal) : undefined;
}

/**
 * The tether of a signal derived from `parent`. The first derivation from the job's cancel signal gets a link of its own; a signal
 * derived from that one shares it, so every request of the link is counted where the link decides whether to forward a cancel.
 */
export function deriveTether(parent: AbortSignal | null | undefined, child: AbortSignal): CancelTether | undefined {
  const inherited = tetherOf(parent);
  if (!inherited) return undefined;
  const tether = parent === inherited.userSignal ? inherited.link() : inherited;
  tethers.set(child, tether);
  return tether;
}

/** Marks a POST as sent for a signal that may be tethered; throws `canceled()` when the user got there first. Untethered signals are untouched. */
export function beginTetheredPost(signal: AbortSignal | null | undefined, canceled: () => Error): () => void {
  const tether = tetherOf(signal);
  if (!tether) return () => {};
  const end = tether.beginPost();
  if (!end) throw canceled();
  return end;
}

const tails = new Set<Promise<void>>();

/** A canceled job's request is still being received: `work` settles when it has been stored or has ended. */
export function registerTail(work: Promise<unknown>): void {
  const tail: Promise<void> = work.then(() => undefined, () => undefined).then(() => { tails.delete(tail); });
  tails.add(tail);
}

export function activeTailCount(): number {
  return tails.size;
}

/** Resolves when every tail has ended. */
export async function settleTails(): Promise<void> {
  while (tails.size > 0) await Promise.all([...tails]);
}
