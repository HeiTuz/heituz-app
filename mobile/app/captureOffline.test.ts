import assert from "node:assert/strict";
import { test } from "node:test";
import { once } from "node:events";
import { createServer } from "node:http";
import {
  frontPhotoIssues, guideForReasons, initialCaptureClock, stepCapture,
} from "./captureGuide.ts";
import { faceReducer, initialState, nextCutIndex, type FaceState } from "./faceModel.ts";

/**
 * faceReducer와 captureGuide만 실행한다.
 * FaceScreens, captureSession, 시뮬레이터, trial.make는 여기서 돌지 않는다.
 * fetch 호출이 0이라는 결과도 그 순수 함수에만 해당하며, S14/S15 화면의 cloud 0 증거가 아니다.
 */
function reachCaptureConfirm(): FaceState {
  let state = faceReducer(initialState, { type: "agree", value: true });
  assert.equal(nextCutIndex(state), 0);
  state = faceReducer(state, { type: "setShot", index: 0, path: "file:///heituz-trial/front.png" });
  state = faceReducer(state, { type: "skipCut", index: 1 });
  state = faceReducer(state, { type: "setShot", index: 2, path: "file:///heituz-trial/right.png" });
  const started = stepCapture(initialCaptureClock(), 0, true, true, 0);
  const clock = stepCapture(started.clock, 500, true, true, 0);
  assert.equal(clock.auto, true);
  assert.equal(guideForReasons(["face_count"]), "한 사람만 나오게 해 주세요.");
  assert.deepEqual(frontPhotoIssues({ faces: 1, widthRatio: 0.45, noseOffset: 0 }), []);
  assert.equal(nextCutIndex(state), -1);
  return state;
}

test("순수 촬영 흐름은 global fetch를 호출하지 않고, 센티널은 다른 주소의 실제 fetch도 센다", async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (...args) => {
    calls += 1;
    return original(...args);
  };
  const server = createServer((_req, res) => {
    res.writeHead(204);
    res.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing loopback");
  try {
    const before = calls;
    const state = reachCaptureConfirm();
    assert.equal(state.agreed, true);
    assert.equal(calls, before);
    const response = await globalThis.fetch("http://127.0.0.1:" + address.port + "/not-the-capture-path");
    assert.equal(response.status, 204);
    assert.equal(calls, before + 1);
  } finally {
    globalThis.fetch = original;
    server.closeAllConnections();
    await new Promise((resolve) => server.close(() => resolve(undefined)));
  }
});
