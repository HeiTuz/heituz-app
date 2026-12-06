import assert from "node:assert/strict";
import { test } from "node:test";
import { flowReducer, initialFlowState, showFaceCard } from "./firstFlow.ts";
import {
  afterSignupConsent, consentInvitesFace, enrollFace, initialFacePrompt, shouldOfferFaceCard, skipFacePrompt,
} from "./faceModel.ts";

test("다른 결과에 남은 faceCard는 이번 세션의 첫 카드를 막지 않는다", () => {
  const skipped = skipFacePrompt({ ...initialFacePrompt, signupInvited: true });
  assert.equal(shouldOfferFaceCard(skipped), true);
  const old = flowReducer(initialFlowState, { type: "saveTrial", path: "/old.png", offerFaceCard: true });
  const next = flowReducer(old, { type: "saveTrial", path: "/new.png", offerFaceCard: true });
  assert.equal(next.items.find((item) => item.path === "/old.png")?.faceCard, "open");
  assert.equal(next.items.find((item) => item.path === "/new.png")?.faceCard, undefined);
  assert.equal(showFaceCard(next.sessionFaceCardId, next.items.find((item) => item.path === "/old.png")), true);
  assert.equal(showFaceCard(null, next.items.find((item) => item.path === "/old.png")), false);
  const closed = flowReducer(next, { type: "closeFaceCard", itemId: next.sessionFaceCardId! });
  assert.equal(closed.items.find((item) => item.path === "/old.png")?.faceCard, "closed");
  assert.equal(closed.items.find((item) => item.path === "/new.png")?.faceCard, undefined);
  assert.equal(showFaceCard(closed.sessionFaceCardId, closed.items.find((item) => item.path === "/old.png")), false);
});

test("가입 동의만 최초 권유를 열고 등록한 뒤에는 건너뛰거나 동의를 다시 해도 권유하지 않는다", () => {
  assert.equal(consentInvitesFace(initialFacePrompt, false), false);
  assert.equal(consentInvitesFace(initialFacePrompt, true), true);
  const invited = afterSignupConsent(initialFacePrompt);
  assert.equal(consentInvitesFace(invited, true), false);
  assert.equal(shouldOfferFaceCard(invited), false);
  assert.equal(shouldOfferFaceCard(skipFacePrompt(invited)), true);
  assert.equal(shouldOfferFaceCard(skipFacePrompt(enrollFace(invited))), false);
});
