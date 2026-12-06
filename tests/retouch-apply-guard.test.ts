import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { runWithRetouchGuard } from "../ui/src/lib/retouch/applyGuard.ts";

function harness(answer: boolean) {
  const calls = { asked: 0, ran: 0 };
  const ask = async () => {
    calls.asked += 1;
    return answer;
  };
  const run = async () => {
    calls.ran += 1;
  };
  return { calls, ask, run };
}

describe("annotation bake guard", () => {
  it("asks first when unapplied retouch edits are open, and does nothing on a no", async () => {
    const { calls, ask, run } = harness(false);
    await runWithRetouchGuard({ retouchOpen: true, neutral: false, ask, run });
    assert.deepEqual(calls, { asked: 1, ran: 0 });
  });

  it("bakes after a yes", async () => {
    const { calls, ask, run } = harness(true);
    await runWithRetouchGuard({ retouchOpen: true, neutral: false, ask, run });
    assert.deepEqual(calls, { asked: 1, ran: 1 });
  });

  it("does not ask when the panel is closed or the recipe is neutral", async () => {
    for (const [retouchOpen, neutral] of [[false, false], [true, true], [false, true]] as const) {
      const { calls, ask, run } = harness(false);
      await runWithRetouchGuard({ retouchOpen, neutral, ask, run });
      assert.deepEqual(calls, { asked: 0, ran: 1 }, `open=${retouchOpen} neutral=${neutral}`);
    }
  });
});
