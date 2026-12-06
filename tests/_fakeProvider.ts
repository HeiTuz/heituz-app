import sharp from "sharp";
import type { DispatchIo, StepDriver } from "../lib/engine/core.ts";
import type { ResultToCommit } from "../lib/engine/resultCommit.ts";

/**
 * A provider that exists only in memory: it counts every dispatch, never touches the
 * network, and can be told how to misbehave. A "dispatch" here is the moment the request
 * would have left the process, so `calls` is exactly the number of paid submissions.
 */
export type FakeBehavior =
  | { kind: "success" }
  /** The provider refuses the request: a definite failure, nothing produced. */
  | { kind: "reject"; status: number; code: string }
  /** The provider did the work, but the answer never reached us (receipt lost). */
  | { kind: "receipt-lost" }
  /** The provider accepts work and returns a task id; the result needs a later lookup. */
  | { kind: "accept-then-hang"; taskId: string };

export async function tinyPng(color = "#2168b0"): Promise<Buffer> {
  return sharp({ create: { width: 4, height: 4, channels: 3, background: color } }).png().toBuffer();
}

export class FakeProvider {
  behavior: FakeBehavior = { kind: "success" };
  readonly calls: Array<{ prompt: string; taskId: string | null }> = [];
  /** While set, dispatch waits for it before answering (delayed completion). */
  private gate: Promise<void> | null = null;
  private openGate: (() => void) | null = null;
  readonly looked: string[] = [];

  constructor(private readonly png: Buffer) {}

  hold(): () => void {
    this.gate = new Promise<void>((resolve) => { this.openGate = resolve; });
    return () => { this.openGate?.(); this.gate = null; this.openGate = null; };
  }

  driver(prompt: string): StepDriver {
    return { dispatch: (io: DispatchIo) => this.dispatch(prompt, io) };
  }

  private async dispatch(prompt: string, io: DispatchIo): Promise<ResultToCommit> {
    if (io.resume) return this.lookUp(io);
    this.calls.push({ prompt, taskId: null });
    const behavior = this.behavior;
    if (behavior.kind === "accept-then-hang") {
      this.calls[this.calls.length - 1]!.taskId = behavior.taskId;
      io.accepted(behavior.taskId);
      await this.gate;
      throw Object.assign(new Error("connection dropped while waiting for the task"), { code: "NETWORK_FAILED" });
    }
    await this.gate;
    io.signal.throwIfAborted();
    if (behavior.kind === "reject") throw Object.assign(new Error(`provider rejected: ${behavior.code}`), { status: behavior.status, code: behavior.code });
    if (behavior.kind === "receipt-lost") throw Object.assign(new Error("response lost"), { code: "PROVIDER_RECEIPT_LOST" });
    return this.result(prompt);
  }

  /** GET-only lookup of an accepted task: never counts as a dispatch. */
  private async lookUp(io: DispatchIo): Promise<ResultToCommit> {
    this.looked.push(io.taskId ?? "");
    return this.result("looked-up");
  }

  private result(prompt: string): ResultToCommit {
    return { b64: this.png.toString("base64"), ext: "png", meta: { prompt, provider: "fake" } };
  }
}
