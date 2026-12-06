import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function readSource(relPath) {
  return readFileSync(join(root, relPath), "utf8");
}

test("web async generation surfaces capacity failure without automatic resend", () => {
  const helper = readSource("ui/src/lib/asyncJobSubmit.ts");
  assert.match(helper, /submitAsyncJobWithCapacityRetry/);
  assert.doesNotMatch(helper, /while \(true\)|await wait\(|continue;/);
  assert.match(helper, /throw parseError\(res, data\)/);
  assert.match(helper, /JSON\.stringify\(\{ \.\.\.payload, async: true, requestId \}\)/);
});

test("classic, multimode, video, and node stream clients use capacity retry submitter", () => {
  const generation = readSource("ui/src/lib/api-generation.ts");
  const nodeApi = readSource("ui/src/lib/nodeApi.ts");
  const nodeStore = readSource("ui/src/store/storeNodeGenImpl.ts");

  assert.match(generation, /import \{ mergeAbortSignals, submitAsyncJobWithCapacityRetry \} from "\.\/asyncJobSubmit"/);
  assert.match(nodeApi, /import \{ mergeAbortSignals, submitAsyncJobWithCapacityRetry \} from "\.\/asyncJobSubmit"/);

  for (const endpoint of ["/api/generate", "/api/generate/multimode", "/api/video/generate"]) {
    assert.match(generation, new RegExp(`url: "${endpoint.replaceAll("/", "\\/")}"`));
  }
  assert.match(nodeApi, /url: "\/api\/runs"/);

  assert.equal((generation.match(/submitAsyncJobWithCapacityRetry/g) ?? []).length, 4);
  assert.equal((nodeApi.match(/submitAsyncJobWithCapacityRetry/g) ?? []).length, 2);
  assert.equal((generation.match(/submitController\.abort\(\)/g) ?? []).length, 9);
  // The submit is aborted from one place, which the timeout, an already-aborted signal and a later abort all call.
  assert.equal((nodeApi.match(/submitController\.abort\(\)/g) ?? []).length, 1);
  assert.equal((nodeApi.match(/abortRun\(/g) ?? []).length, 3);
  assert.match(nodeStore, /registerFlightAbort\(flightId,\s*controller\)/);
  assert.match(nodeStore, /postRunStream\([\s\S]*\{ signal: controller\.signal \}/);
  assert.match(nodeStore, /clearFlightAbort\(flightId\)/);
});
