/**
 * S11: the cancel tether (lib/detachedTransport.ts) and the one place the OAuth signal chain reads it (lib/oauthJobDeadline.ts).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  activeTailCount, attachCancelTether, beginTetheredPost, deriveTether, registerTail, settleTails, tetherOf,
} from "../lib/detachedTransport.ts";
import { createOAuthJobDeadline, createOAuthRequestDeadline } from "../lib/oauthJobDeadline.ts";

describe("cancel tether", () => {
  it("a request begun before the cancel is counted until it ends; one begun after sends nothing", () => {
    const user = new AbortController();
    const tether = attachCancelTether(user.signal);
    assert.equal(tether.detached, false);
    const end = tether.beginPost()!;
    assert.equal(tether.detached, true);
    user.abort();
    assert.equal(tether.beginPost(), null);
    end();
    end();
    assert.equal(tether.detached, false, "ending twice counts once");
  });

  it("a link counts its own requests and the job's total", () => {
    const user = new AbortController();
    const root = attachCancelTether(user.signal);
    const child = new AbortController();
    const first = deriveTether(user.signal, child.signal)!;
    const other = deriveTether(user.signal, new AbortController().signal)!;
    assert.notEqual(first, other, "each link of the chain has its own tether");
    const grandchild = new AbortController();
    assert.equal(deriveTether(child.signal, grandchild.signal), first, "a signal derived from a link shares it");
    const end = tetherOf(grandchild.signal)!.beginPost()!;
    assert.deepEqual([first.detached, other.detached, root.detached], [true, false, true]);
    end();
    assert.deepEqual([first.detached, other.detached, root.detached], [false, false, false]);
  });

  it("an untethered signal is untouched", () => {
    const signal = new AbortController().signal;
    assert.equal(tetherOf(signal), undefined);
    assert.equal(deriveTether(signal, new AbortController().signal), undefined);
    beginTetheredPost(signal, () => new Error("never"))();
    assert.throws(() => {
      const user = new AbortController();
      attachCancelTether(user.signal);
      user.abort();
      beginTetheredPost(user.signal, () => new Error("canceled"));
    }, /canceled/);
  });

  it("a tail counts until its work settles, failed or not", async () => {
    let finish!: () => void;
    registerTail(new Promise<void>((resolve) => { finish = resolve; }));
    registerTail(Promise.reject(new Error("tail failed")));
    assert.equal(activeTailCount(), 2);
    finish();
    await settleTails();
    assert.equal(activeTailCount(), 0);
  });
});

describe("the OAuth chain forwards a cancel link by link", () => {
  it("a link whose request is on the wire ignores the cancel and still ends at its deadline; another link follows the cancel", async () => {
    const user = new AbortController();
    attachCancelTether(user.signal);
    const sending = createOAuthJobDeadline(10_000, user.signal);
    const waiting = createOAuthJobDeadline(10_000, user.signal);
    const request = createOAuthRequestDeadline(10_000, sending.signal);
    const end = tetherOf(request.signal)!.beginPost()!;
    try {
      user.abort();
      assert.equal(sending.signal.aborted, false);
      assert.equal(request.signal.aborted, false);
      assert.equal(waiting.signal.aborted, true, "a planner step of another attempt is still cut");
    } finally { end(); sending.dispose(); waiting.dispose(); request.dispose(); }
  });

  it("the deadline of a link that ignored the cancel still ends it", async () => {
    const user = new AbortController();
    attachCancelTether(user.signal);
    const sending = createOAuthJobDeadline(30, user.signal);
    const end = tetherOf(sending.signal)!.beginPost()!;
    try {
      user.abort();
      assert.equal(sending.signal.aborted, false);
      await new Promise<void>((resolve) => sending.signal.addEventListener("abort", () => resolve(), { once: true }));
      assert.equal((sending.signal.reason as { code?: string }).code, "OAUTH_IMAGE_TIMEOUT");
    } finally { end(); sending.dispose(); }
  });

  it("a cancel that came while the request was on the wire ends the link once the request is answered, so what follows does not wait", () => {
    const user = new AbortController();
    attachCancelTether(user.signal);
    const sending = createOAuthJobDeadline(10_000, user.signal);
    const end = tetherOf(sending.signal)!.beginPost()!;
    user.abort();
    assert.equal(sending.signal.aborted, false, "the request on the wire is not cut");
    end();
    assert.equal(sending.signal.aborted, true, "the cancel the link held back is delivered");
    assert.equal((sending.signal.reason as { code?: string }).code, "GENERATION_CANCELED");
    sending.dispose();
  });

  it("a link disposed while holding a cancel back does not deliver it later", () => {
    const user = new AbortController();
    attachCancelTether(user.signal);
    const sending = createOAuthJobDeadline(10_000, user.signal);
    const end = tetherOf(sending.signal)!.beginPost()!;
    user.abort();
    sending.dispose();
    end();
    assert.equal(sending.signal.aborted, false);
  });

  it("a link without a deadline cannot wait for one: the cancel cuts the request", () => {
    for (const timeoutMs of [0, -5, Number.NaN]) {
      const user = new AbortController();
      attachCancelTether(user.signal);
      const sending = createOAuthJobDeadline(timeoutMs, user.signal);
      const end = tetherOf(sending.signal)!.beginPost()!;
      user.abort();
      assert.equal(sending.signal.aborted, true, `timeout ${timeoutMs}: nothing else would ever end this request`);
      end(); sending.dispose();
    }
  });

  it("without a tether a cancel ends the link as before", () => {
    const user = new AbortController();
    const link = createOAuthJobDeadline(10_000, user.signal);
    user.abort();
    assert.equal(link.signal.aborted, true);
    link.dispose();
  });
});
