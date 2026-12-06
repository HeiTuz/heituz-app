import type { TrialWallet } from "./trialWallet";

export type EnrollmentJob = {
  kind: Parameters<TrialWallet["reserve"]>[0];
  status: "pending" | "done" | "failed";
  startedAt: number;
  id: number;
};

function scheduleTimer(run: () => void, delayMs: number) {
  const timer = setTimeout(run, delayMs);
  return () => clearTimeout(timer);
}

export function createEnrollmentJobs(
  publish: (job: EnrollmentJob | null) => void,
  schedule = scheduleTimer,
) {
  let nextId = 0;
  let active: { cancel: () => void } | null = null;
  return {
    start(kind: EnrollmentJob["kind"], wallet: Pick<TrialWallet, "reserve">, delayMs: number, complete: () => boolean) {
      if (active) return false;
      const reservation = wallet.reserve(kind);
      if (!reservation) return false;
      const job: EnrollmentJob = { kind, status: "pending", startedAt: Date.now(), id: ++nextId };
      const stop = schedule(() => {
        if (active !== task) return;
        const success = complete();
        active = null;
        reservation.finish(success);
        publish({ ...job, status: success ? "done" : "failed" });
      }, delayMs);
      const task = {
        cancel() {
          stop();
          reservation.finish(false);
        },
      };
      active = task;
      publish(job);
      return true;
    },
    clear(publishReset = true) {
      const task = active;
      active = null;
      task?.cancel();
      if (publishReset) publish(null);
    },
  };
}
