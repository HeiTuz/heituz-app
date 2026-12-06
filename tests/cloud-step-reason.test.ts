import assert from "node:assert/strict";
import { after, test } from "node:test";
import { falSetup, runFal, type FalSetup } from "./_falHarness.ts";
import { CloudClient, CloudClientError } from "../lib/cloud/client.ts";
import { cloudPort } from "../lib/fal/cloudPort.ts";

/** A refusal from the cloud (here: the terms changed) is a coded failed attempt, and the step of the run view carries the same code and reason. */

const setups: FalSetup[] = [];
after(async () => { for (const s of setups) { await s.fx.close(); await s.fake.close(); } });

test("a coded 4xx of the cloud reaches the step's reasonCode and reason, not only the attempt's", async () => {
  const client = new CloudClient("http://127.0.0.1:1", () => "session");
  client.quote = async () => { throw new CloudClientError("CLOUD_CONSENT_REQUIRED", 403); };
  const s = await falSetup({ context: { cloudSession: { loggedIn: () => true } as never, cloudPort: cloudPort(client, undefined, () => 99) } });
  setups.push(s);
  const { attempt, created } = await runFal(s.fx, s.session(), "cloud-consent-step");
  assert.deepEqual([attempt!.status, attempt!.reasonCode], ["failed", "CLOUD_CONSENT_REQUIRED"]);
  assert.equal(s.fake.posts.length, 0, "the cloud port was used, not the app's fal key");
  const step = s.fx.modules.ledger.listSteps(s.fx.core.db, created!.run.id)[0]!;
  assert.deepEqual([step.status, step.reasonCode], ["failed", "CLOUD_CONSENT_REQUIRED"]);
  assert.equal(step.reason, attempt!.reason);
  assert.match(step.reason ?? "", /CLOUD_CONSENT_REQUIRED/);
});
