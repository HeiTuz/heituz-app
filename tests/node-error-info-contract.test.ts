import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import {
  buildNodeErrorInfo,
  nodeRetryAction,
  refusalMessageKey,
  type NodeRetryAction,
} from "../ui/src/lib/nodeErrorInfo.ts";
import { errorCodes, type ImaErrorCode } from "../ui/src/lib/errorCodes.ts";

/** Expected inline-node action for every registry code (wp2 audit blocker #1). */
const EXPECTED: Record<ImaErrorCode, NodeRetryAction> = {
  KIE_NOT_CONFIGURED: "fix-input",
  KIE_SUBMISSION_UNKNOWN: "fix-input",
  KIE_MODEL_MOVED: "fix-input",
  KIE_RECOVERY_MODEL_MOVED: "fix-input",
  KIE_IMAGE_FORMAT_UNSUPPORTED: "fix-input",
  KIE_IMAGE_TOO_LARGE: "fix-input",
  KIE_UPLOAD_FAILED: "retry",
  KIE_UPLOAD_RESPONSE_INVALID: "retry",
  LAN_TOKEN_REQUIRED: "fix-input",
  REF_TOO_LARGE: "fix-input",
  REF_NOT_BASE64: "fix-input",
  REF_EMPTY: "fix-input",
  REF_TOO_MANY: "fix-input",
  TOO_MANY_INPUT_IMAGES: "fix-input",
  MINIMAX_MODEL_REQUIRES_REFERENCE: "fix-input",
  NAI_REF_UNSUPPORTED: "fix-input",
  NAI_EDIT_UNSUPPORTED: "fix-input",
  // cta "reauth" routes the node card to Settings, where the token is pasted.
  NAI_API_KEY_MISSING: "auth",
  GROK_API_KEY_MISSING: "auth",
  GROK_SUBSCRIPTION_REQUIRED: "fix-input",
  GROK_IMAGE_MODERATION_BLOCKED: "fix-input",
  NAI_AUTH_FAILED: "auth",
  NAI_SUBSCRIPTION_REQUIRED: "fix-input",
  NAI_USAGE_EXHAUSTED: "fix-input",
  NAI_RATE_LIMITED: "retry",
  NAI_BAD_REQUEST: "fix-input",
  NAI_ZIP_INVALID: "retry",
  NAI_ZIP_UNSUPPORTED: "retry",
  NAI_ZIP_TOO_LARGE: "retry",
  NAI_RESPONSE_NOT_ZIP: "retry",
  NAI_IMAGE_INVALID: "retry",
  NAI_EMPTY_IMAGE: "retry",
  NAI_MASK_UNSUPPORTED: "fix-input",
  NAI_UPSTREAM_ERROR: "retry",
  FAL_ACCOUNT_LOCKED: "fix-input",
  FAL_SUBMISSION_REJECTED: "fix-input",
  FAL_AUTH_REJECTED: "fix-input",
  FAL_NOT_CONFIGURED: "fix-input",
  FAL_LOOKUP_UNAUTHORIZED: "fix-input",
  FAL_CONTENT_POLICY: "fix-input",
  FAL_START_TIMEOUT: "retry",
  FAL_REPEATED_CHARGEABLE_FAILURE: "fix-input",
  MODERATION_REFUSED: "fix-input",
  SAFETY_REFUSAL: "fix-input",
  EMPTY_RESPONSE: "retry",
  STREAM_PARSE_FAILED: "retry",
  IMAGE_TOOL_NOT_CALLED: "retry",
  WEB_SEARCH_ONLY_RESPONSE: "retry",
  IMAGE_TOOL_FAILED: "retry",
  IMAGE_TOOL_COMPLETED_WITHOUT_RESULT: "retry",
  PROVIDER_EMPTY_IMAGE: "retry",
  OAUTH_IMAGE_CAPABILITY_UNAVAILABLE: "fix-input",
  RESPONSES_STREAM_ERROR: "retry",
  UPSTREAM_5XX: "retry",
  AUTH_CHATGPT_EXPIRED: "auth",
  // A connected account that cannot carry the request: connect, log in again, or switch (all in the account settings), or retry a moment later.
  ACCOUNT_LOGIN_REQUIRED: "auth",
  ACCOUNT_EXPIRED: "auth",
  ACCOUNT_LIMIT_REACHED: "auth",
  ACCOUNT_TEMPORARY: "retry",
  ACCOUNT_ACCESS_DENIED: "fix-input",
  AUTH_API_KEY_INVALID: "auth",
  NETWORK_FAILED: "retry",
  OAUTH_UNAVAILABLE: "retry",
  INVALID_REQUEST: "fix-input",
  INVALID_MODERATION: "fix-input",
  APIKEY_DISABLED: "auth",
  AGY_GENERATION_FAILED: "retry",
  AGY_TIMEOUT: "retry",
  JOB_TRACKING_TIMEOUT: "fix-input",
  // Refused before anything was sent (a rule-breaking saved graph) or because the node's earlier attempt may have been billed.
  WORKFLOW_INVALID: "fix-input",
  RUN_STEP_UNCERTAIN: "fix-input",
  RUN_STEP_IN_PROGRESS: "fix-input",
  // A run of several nodes: a step not sent because of another step, and refusals made while planning. Nothing to retry on the node.
  UPSTREAM_FAILED: "fix-input",
  UPSTREAM_UNKNOWN: "fix-input",
  RUN_BLOCKED_UNKNOWN: "fix-input",
  SPEND_CAP_EXCEEDED: "fix-input",
  SPEND_ESTIMATE_UNAVAILABLE: "fix-input",
  CREDIT_ESTIMATE_UNAVAILABLE: "fix-input",
  CREDIT_INSUFFICIENT_BALANCE: "fix-input",
  CREDIT_QUOTE_EXCEEDS_ESTIMATE: "fix-input",
  CLOUD_CREDIT_BETA_REQUIRED: "fix-input",
  CLOUD_SESSION_REQUIRED: "fix-input",
  PLAN_CHANGED: "fix-input",
  CLOUD_CONSENT_REQUIRED: "fix-input",
  // A styling node that cannot run: refused before billing, the node has to change.
  STYLING_SLOT_INVALID: "fix-input",
  STYLING_MODEL_REQUIRED: "fix-input",
  STYLING_GARMENT_REQUIRED: "fix-input",
  STYLING_SLOT_CONFLICT: "fix-input",
  STYLING_DUPLICATE_REFERENCE: "fix-input",
  STYLING_TOO_MANY_REFERENCES: "fix-input",
  STYLING_EXTRA_INPUTS: "fix-input",
  STYLING_PROMPT_STALE: "fix-input",
  STYLING_REFERENCE_SHIFTED: "fix-input",
  STYLING_VIDEO_UNSUPPORTED: "fix-input",
  GRAPH_VERSION_MISMATCH: "fix-input",
  AGY_PROCESS_ERROR: "retry",
  AGY_QUOTA_EXHAUSTED: "auth",
  AGY_PARSE_FAILED: "retry",
  AGY_ARTIFACT_NOT_FOUND: "retry",
  DB_ERROR: "retry",
  UNKNOWN: "retry",
};

describe("node error info contracts", () => {
  it("tracking expiry wrappers remain safe and nonretryable", () => {
    for (const code of ["JOB_TRACKING_TIMEOUT", "UNKNOWN", "UNREGISTERED_WRAPPER"]) {
      const info = buildNodeErrorInfo({ code, rawCode: "JOB_TRACKING_TIMEOUT",
        message: "secret request token", errorClass: "AUTH_EXPIRED" });
      assert.equal(info.code, "JOB_TRACKING_TIMEOUT");
      assert.equal(info.message, "Job tracking expired; upstream completion is unknown. Inspect history before retrying.");
      assert.equal(info.action, "fix-input");
      assert.equal(info.retryable, false);
    }
  });
  it("EI-00 exhaustively maps every registry code to the audited action", () => {
    for (const code of Object.keys(errorCodes) as ImaErrorCode[]) {
      assert.equal(nodeRetryAction(code), EXPECTED[code], `action mismatch for ${code}`);
    }
  });

  it("EI-01 moderation refusal is not retryable", () => {
    const err = Object.assign(new Error("moderation refused"), { code: "MODERATION_REFUSED" });
    const info = buildNodeErrorInfo(err);
    assert.equal(info.code, "MODERATION_REFUSED");
    assert.equal(info.retryable, false);
    assert.equal(info.action, "fix-input");
  });

  it("EI-02 network-class failures are retryable via message classification", () => {
    const info = buildNodeErrorInfo(new Error("fetch failed: ECONNRESET"));
    assert.equal(info.code, "NETWORK_FAILED");
    assert.equal(info.retryable, true);
    assert.equal(info.action, "retry");
  });

  it("EI-03 expired ChatGPT auth points to auth remediation", () => {
    const info = buildNodeErrorInfo(new Error("Your token is expired, sign in again"));
    assert.equal(info.code, "AUTH_CHATGPT_EXPIRED");
    assert.equal(info.action, "auth");
    assert.equal(info.retryable, false);
  });

  it("Grok image key refusal points to provider settings instead of retry", () => {
    const info = buildNodeErrorInfo(Object.assign(new Error("Grok API key is required"), {
      code: "GROK_API_KEY_MISSING", status: 401,
    }));
    assert.equal(info.code, "GROK_API_KEY_MISSING");
    assert.equal(info.action, "auth");
    assert.equal(info.retryable, false);
  });

  it("EI-03b registry consistency: auth actions only for reauth/account codes", () => {
    for (const code of Object.keys(errorCodes) as ImaErrorCode[]) {
      const action = nodeRetryAction(code);
      if (errorCodes[code].cta === "reauth") assert.equal(action, "auth");
      if (action === "retry") assert.equal(buildNodeErrorInfo(Object.assign(new Error("x"), { code })).retryable, true);
    }
  });


  it("fal account lock and submission refusal are not a node retry", () => {
    for (const code of ["FAL_ACCOUNT_LOCKED", "FAL_SUBMISSION_REJECTED"]) {
      const info = buildNodeErrorInfo(Object.assign(new Error("fal refused"), { code }));
      assert.equal(info.code, code);
      assert.equal(info.action, "fix-input");
      assert.equal(info.retryable, false);
    }
  });
  it("cloud refusal codes use the app's own node-card text key", () => {
    for (const code of ["CREDIT_QUOTE_EXCEEDS_ESTIMATE", "CLOUD_CREDIT_BETA_REQUIRED", "CLOUD_SESSION_REQUIRED"] as const) {
      assert.ok(refusalMessageKey(code));
      assert.equal(refusalMessageKey(code), errorCodes[code].toastKey);
    }
  });

  it("EI-04 store wires errorInfo through failure, success, and cancel paths", () => {
    const store = readFileSync("ui/src/store/storeNodeGenImpl.ts", "utf-8");
    assert.match(store, /errorInfo: buildNodeErrorInfo\(err\)/);
    // Start and cancel clear it in the store; success clears it through completedNodeData (executed below).
    const resets = store.match(/errorInfo: null/g) ?? [];
    assert.ok(resets.length >= 2, `expected >=2 errorInfo resets, saw ${resets.length}`);
    assert.match(store, /completedNodeData\(n\.data,res,execution\)/);
    return import("../ui/src/lib/nodeExecutionSnapshot.ts").then(({ completedNodeData }) => {
      const snapshot: any = { request: { provider: "openai", model: "m", size: "1024x1024", prompt: "p" }, referenceDigests: [], mpw: [] };
      const failed: any = { status: "error", prompt: "p", error: "boom", errorInfo: { code: "X", kind: "unknown" } };
      const done: any = completedNodeData(failed, { nodeId: "n1", url: "/generated/n1.png" }, snapshot);
      assert.equal(done.errorInfo, null);
      assert.equal(done.error, undefined);
    });
  });

  it("EI-05 image node renders code-aware retry and CTA affordances", () => {
    const node = readFileSync("ui/src/components/node-canvas/NodeFooterFix.tsx", "utf-8");
    assert.match(node, /action !== "retry"/);
    assert.match(node, /onClick=\{onRetry\}/);
    assert.match(node, /t\("node\.errorAuthCta"\)/);
    assert.match(node, /t\("node\.errorFixCta"\)/);
  });

  it("EI-06 i18n carries the retry and CTA keys in both locales", () => {
    for (const locale of ["en", "ko"]) {
      const dict = JSON.parse(readFileSync(`ui/src/i18n/${locale}.json`, "utf-8"));
      for (const key of ["retry", "retryTitle", "errorAuthCta", "errorFixCta"]) {
        assert.equal(typeof dict.node[key], "string", `${locale} node.${key}`);
      }
      assert.equal(typeof dict.nodeBatch.partialFinished, "string");
    }
  });
});
