import test from "node:test";
import assert from "node:assert/strict";
import {
  errorCodeFrom,
  isNonRetryableGenerationError,
  normalizeGenerationFailure,
  statusForErrorCode,
} from "../lib/generationErrors.ts";
import { PROVIDER_ERROR_MAP } from "../lib/errors/providerMap.ts";
import { errorCodes } from "../ui/src/lib/errorCodes.ts";
import { subscribe } from "../lib/eventBus.ts";
import { writeNodeError, nodeErrorDetails } from "../lib/nodeHelpers.ts";
import { parseSseErrorPayload } from "../ui/src/lib/sseStreamError.ts";
import { buildNodeErrorInfo } from "../ui/src/lib/nodeErrorInfo.ts";
import { readFileSync } from "node:fs";

test("unrecognized error names keep the numeric fallback status", () => {
  for (const code of ["constructor", "toString", "__proto__", "not-a-provider-code"]) {
    assert.equal(statusForErrorCode(code, 502), 502);
  }
});

test("missing direct Grok image key is a non-retryable 401 passthrough", () => {
  const err = Object.assign(new Error("Grok API key is required for grok-api image generation"), {
    code: "GROK_API_KEY_MISSING", status: 401,
  });
  assert.equal(statusForErrorCode(err.code), 401);
  assert.equal(errorCodeFrom(err), "GROK_API_KEY_MISSING");
  assert.equal(isNonRetryableGenerationError(err), true);
  const normalized = normalizeGenerationFailure(err);
  assert.equal(normalized.code, "GROK_API_KEY_MISSING");
  assert.equal(normalized.status, 401);
  assert.equal(normalized.message, err.message);
  assert.equal(normalizeGenerationFailure({ code: err.code, message: err.message }).status, 401);
});

test("upstream 4xx validation errors normalize to INVALID_REQUEST", () => {
  const err: Error & {
    status?: number; code?: string;
    upstreamCode?: string; upstreamType?: string; upstreamParam?: string;
    eventCount?: number; size?: string; quality?: string; model?: string;
    referenceMismatchCount?: number; referenceDiagnostics?: unknown;
    retryKind?: string; referencesDroppedOnRetry?: boolean;
  } = new Error("Invalid size '512x512'. Requested resolution is below the current minimum pixel budget.");
  err.status = 400;
  err.code = "OAUTH_UPSTREAM_ERROR";
  err.upstreamCode = "invalid_value";
  err.upstreamType = "invalid_request_error";
  err.upstreamParam = "tools[0].size";

  assert.equal(errorCodeFrom(err), "INVALID_REQUEST");
  assert.equal(isNonRetryableGenerationError(err), true);

  const normalized = normalizeGenerationFailure(err);
  assert.equal(normalized.code, "INVALID_REQUEST");
  assert.equal(normalized.status, 400);
  assert.equal(normalized.message, err.message);
  assert.equal(normalized.upstreamCode, "invalid_value");
});

test("explicit safety refusals remain safety refusals", () => {
  const err: Error & {
    status?: number; code?: string;
    upstreamCode?: string; upstreamType?: string; upstreamParam?: string;
    eventCount?: number; size?: string; quality?: string; model?: string;
    referenceMismatchCount?: number; referenceDiagnostics?: unknown;
    retryKind?: string; referencesDroppedOnRetry?: boolean;
  } = new Error("moderation refused");
  err.status = 422;
  err.code = "MODERATION_REFUSED";

  assert.equal(isNonRetryableGenerationError(err), false);
  const normalized = normalizeGenerationFailure(err);
  assert.equal(normalized.code, "SAFETY_REFUSAL");
  assert.equal(normalized.status, 422);
});

test("OAUTH_UPSTREAM_ERROR is passthrough, not SAFETY_REFUSAL", () => {
  const err: Error & {
    status?: number; code?: string;
    upstreamCode?: string; upstreamType?: string; upstreamParam?: string;
    eventCount?: number; size?: string; quality?: string; model?: string;
    referenceMismatchCount?: number; referenceDiagnostics?: unknown;
    retryKind?: string; referencesDroppedOnRetry?: boolean;
  } = new Error("OAuth proxy returned 502");
  err.status = 502;
  err.code = "OAUTH_UPSTREAM_ERROR";

  const normalized = normalizeGenerationFailure(err);
  assert.equal(normalized.code, "OAUTH_UPSTREAM_ERROR");
  assert.equal(normalized.status, 502);
});

test("OAuth image timeout is passthrough and non-retryable", () => {
  const err: Error & {
    status?: number; code?: string;
    upstreamCode?: string; upstreamType?: string; upstreamParam?: string;
    eventCount?: number; size?: string; quality?: string; model?: string;
    referenceMismatchCount?: number; referenceDiagnostics?: unknown;
    retryKind?: string; referencesDroppedOnRetry?: boolean;
  } = new Error("OAuth image generation timed out");
  err.status = 504;
  err.code = "OAUTH_IMAGE_TIMEOUT";

  assert.equal(errorCodeFrom(err), "OAUTH_IMAGE_TIMEOUT");
  assert.equal(isNonRetryableGenerationError(err), true);

  const normalized = normalizeGenerationFailure(err);
  assert.equal(normalized.code, "OAUTH_IMAGE_TIMEOUT");
  assert.equal(normalized.status, 504);
  assert.equal(normalized.message, err.message);
});

test("empty response with metadata maps to EMPTY_RESPONSE", () => {
  const err: Error & {
    status?: number; code?: string;
    upstreamCode?: string; upstreamType?: string; upstreamParam?: string;
    eventCount?: number; size?: string; quality?: string; model?: string;
    referenceMismatchCount?: number; referenceDiagnostics?: unknown;
    retryKind?: string; referencesDroppedOnRetry?: boolean;
  } = new Error("No image data received");
  err.eventCount = 3;
  err.size = "3840x2160";
  err.quality = "medium";
  err.model = "gpt-5.4-mini";

  const normalized = normalizeGenerationFailure(err);
  assert.equal(normalized.code, "EMPTY_RESPONSE");
  assert.equal(normalized.status, 422);
  assert.match(normalized.message, /3840x2160/);
  assert.match(normalized.message, /gpt-5.4-mini/);
  assert.equal(normalized.diagnosticReason, "experimental_4k_empty_response");
  assert.equal(normalized.eventCount, 3);
});

test("empty response preserves sanitized Responses diagnostics", () => {
  const err: any = new Error("No image data received");
  err.eventCount = 4;
  err.eventTypes = { "response.output_item.done": 2, "response.completed": 1 };
  err.webSearchCalls = 1;
  err.toolTypes = ["web_search", "image_generation"];
  err.toolChoiceKind = "required";
  err.responseDiagnostics = {
    eventTypes: err.eventTypes,
    streamStats: {
      chunkCount: 2,
      bytesRead: 250,
      maxChunkBytes: 200,
      parseSkipCount: 0,
      finalBufferChars: 0,
      sawDoneSentinel: false,
      sawResponseCompleted: true,
    },
    outputItemSummary: [{
      eventType: "response.output_item.done",
      itemType: "web_search_call",
      status: "completed",
      hasResult: false,
      resultChars: 0,
      revisedPromptChars: 0,
      hasError: false,
      errorCode: null,
      errorType: null,
      errorParam: null,
    }],
    imageCallSeen: false,
    imageCallCompleted: false,
    imageCallFailed: false,
    imageResultCount: 0,
    webSearchCallSeen: true,
    messageOutputSeen: true,
    outputTextChars: 42,
  };

  const normalized = normalizeGenerationFailure(err);
  assert.equal(normalized.code, "WEB_SEARCH_ONLY_RESPONSE");
  assert.equal(normalized.diagnosticReason, "web_search_only_response");
  assert.deepEqual(normalized.eventTypes, err.eventTypes);
  assert.equal(normalized.webSearchCalls, 1);
  assert.equal(normalized.responseDiagnostics.outputItemSummary[0].resultChars, 0);
  assert.deepEqual(normalized.toolTypes, ["web_search", "image_generation"]);
  assert.equal(normalized.toolChoiceKind, "required");
});

test("Responses diagnostic codes normalize without collapsing to INVALID_REQUEST", () => {
  for (const code of [
    "STREAM_PARSE_FAILED",
    "IMAGE_TOOL_NOT_CALLED",
    "IMAGE_TOOL_FAILED",
    "IMAGE_TOOL_COMPLETED_WITHOUT_RESULT",
    "RESPONSES_STREAM_ERROR",
  ]) {
    const err: any = new Error("classified no-image response");
    err.code = code;
    err.status = code === "RESPONSES_STREAM_ERROR" ? 502 : 422;
    err.eventCount = 1;
    err.responseDiagnostics = {
      eventTypes: {},
      streamStats: {
        chunkCount: 1,
        bytesRead: 10,
        maxChunkBytes: 10,
        parseSkipCount: 0,
        finalBufferChars: 0,
        sawDoneSentinel: false,
        sawResponseCompleted: true,
      },
      outputItemSummary: [],
      imageCallSeen: false,
      imageCallCompleted: false,
      imageCallFailed: false,
      imageResultCount: 0,
      webSearchCallSeen: false,
      messageOutputSeen: false,
      outputTextChars: 0,
    };

    const normalized = normalizeGenerationFailure(err);
    assert.equal(normalized.code, code);
    assert.equal(normalized.status, err.status);
    assert.notEqual(normalized.code, "INVALID_REQUEST");
    assert.ok(normalized.diagnosticReason);
  }
});

test("Responses stream diagnostic code beats upstream event code classification", () => {
  const err: any = new Error("Responses stream returned an error");
  err.code = "RESPONSES_STREAM_ERROR";
  err.status = 502;
  err.upstreamCode = "invalid_value";
  err.eventType = "error";
  err.eventCount = 1;

  const normalized = normalizeGenerationFailure(err);
  assert.equal(normalized.code, "RESPONSES_STREAM_ERROR");
  assert.equal(normalized.status, 502);
  assert.equal(normalized.upstreamCode, "invalid_value");
  assert.equal(normalized.eventType, "error");
  assert.notEqual(normalized.code, "INVALID_REQUEST");
});

test("explicit generic EMPTY_RESPONSE with status 422 preserves empty metadata", () => {
  const err: any = new Error("No image data received");
  err.code = "EMPTY_RESPONSE";
  err.status = 422;
  err.eventCount = 1;
  err.eventTypes = { "response.completed": 1 };
  err.responseDiagnostics = {
    eventTypes: err.eventTypes,
    streamStats: {
      chunkCount: 1,
      bytesRead: 60,
      maxChunkBytes: 60,
      parseSkipCount: 0,
      finalBufferChars: 0,
      sawDoneSentinel: false,
      sawResponseCompleted: true,
    },
    outputItemSummary: [],
    imageCallSeen: false,
    imageCallCompleted: false,
    imageCallFailed: false,
    imageResultCount: 0,
    webSearchCallSeen: false,
    messageOutputSeen: false,
    outputTextChars: 0,
  };

  const normalized = normalizeGenerationFailure(err);
  assert.equal(normalized.code, "EMPTY_RESPONSE");
  assert.equal(normalized.status, 422);
  assert.equal(normalized.eventCount, 1);
  assert.deepEqual(normalized.eventTypes, err.eventTypes);
  assert.notEqual(normalized.code, "INVALID_REQUEST");
});

test("empty response with reference mismatch preserves diagnostic metadata", () => {
  const err: Error & {
    status?: number; code?: string;
    upstreamCode?: string; upstreamType?: string; upstreamParam?: string;
    eventCount?: number; size?: string; quality?: string; model?: string;
    referenceMismatchCount?: number; referenceDiagnostics?: unknown;
    retryKind?: string; referencesDroppedOnRetry?: boolean;
  } = new Error("No image data received");
  err.eventCount = 2;
  err.size = "2048x1152";
  err.referenceMismatchCount = 1;
  err.referenceDiagnostics = [{
    index: 0,
    declaredMime: "image/png",
    detectedMime: "image/jpeg",
    b64Chars: 100,
    approxBytes: 75,
    source: "dataUrl",
    warnings: ["mime_mismatch"],
  }];
  err.retryKind = "prompt_only";
  err.referencesDroppedOnRetry = true;

  const normalized = normalizeGenerationFailure(err);
  assert.equal(normalized.code, "EMPTY_RESPONSE");
  assert.equal(normalized.diagnosticReason, "reference_mime_mismatch_candidate");
  assert.equal(normalized.referencesDroppedOnRetry, true);
  assert.equal(normalized.referenceDiagnostics[0].b64, undefined);
});

test("unrecognized errors map to UNKNOWN, not SAFETY_REFUSAL", () => {
  const err: Error & {
    status?: number; code?: string;
    upstreamCode?: string; upstreamType?: string; upstreamParam?: string;
    eventCount?: number; size?: string; quality?: string; model?: string;
    referenceMismatchCount?: number; referenceDiagnostics?: unknown;
    retryKind?: string; referencesDroppedOnRetry?: boolean;
  } = new Error("something went wrong");
  err.status = 500;
  err.code = "SOME_RANDOM_CODE";

  const normalized = normalizeGenerationFailure(err);
  assert.equal(normalized.code, "UNKNOWN");
  assert.equal(normalized.status, 500);
});

test("the cloud's consent refusal keeps its code and a 403 instead of becoming UNKNOWN", () => {
  const normalized = normalizeGenerationFailure(Object.assign(new Error("Cloud refused the request (HTTP 403): CLOUD_CONSENT_REQUIRED"), { code: "CLOUD_CONSENT_REQUIRED" }));
  assert.deepEqual([normalized.code, normalized.status], ["CLOUD_CONSENT_REQUIRED", 403]);
});

test("cloud refusals the user can act on keep their code and the server's status; other cloud codes stay UNKNOWN", () => {
  const cases = [
    ["CREDIT_INSUFFICIENT_BALANCE", 402], ["CREDIT_ESTIMATE_UNAVAILABLE", 422], ["CREDIT_QUOTE_EXCEEDS_ESTIMATE", 409],
    ["CLOUD_CREDIT_BETA_REQUIRED", 403], ["CLOUD_SESSION_REQUIRED", 401],
    ["CLOUD_INPUT_CHANGED", 500],
  ] as const;
  for (const [code, status] of cases) {
    const normalized = normalizeGenerationFailure(Object.assign(new Error(`Cloud refused: ${code}`), { code }));
    assert.deepEqual([normalized.code, normalized.status], [status === 500 ? "UNKNOWN" : code, status], code);
  }
});

test("fal account lock and submission refusal stay failed and are not retried", () => {
  const cases = [
    ["FAL_ACCOUNT_LOCKED", 403, "MODEL_UNAVAILABLE"],
    ["FAL_SUBMISSION_REJECTED", 422, "CAPABILITY_UNSUPPORTED"],
  ] as const;
  for (const [code, status, errorClass] of cases) {
    const err = Object.assign(new Error("fal refused"), { code });
    assert.equal(errorCodeFrom(err), code);
    assert.equal(isNonRetryableGenerationError(err), true);
    const normalized = normalizeGenerationFailure(err);
    assert.equal(normalized.code, code);
    assert.equal(normalized.status, status);
    assert.equal(normalized.errorClass, errorClass);
    assert.equal(normalized.rawCode, code);
  }
});

test("fal definite failures keep public code and rawCode through the node event", async () => {
  const cases = [
    ["FAL_ACCOUNT_LOCKED", 403, "MODEL_UNAVAILABLE", "falAccountLocked"],
    ["FAL_SUBMISSION_REJECTED", 422, "CAPABILITY_UNSUPPORTED", "falSubmissionRejected"],
  ] as const;
  for (const locale of ["ko", "en", "zh-Hans", "zh-Hant"]) {
    const dict = JSON.parse(readFileSync(`ui/src/i18n/${locale}.json`, "utf8")) as { errorCard: Record<string, { title?: string; body?: string; cta?: string }> };
    for (const key of ["falAccountLocked", "falSubmissionRejected", "falContentPolicy", "falStartTimeout", "falRepeatedFailure"]) {
      const card = dict.errorCard[key];
      assert.equal(typeof card.title, "string", `${locale}.${key}.title`);
      assert.equal(typeof card.body, "string", `${locale}.${key}.body`);
      assert.equal(typeof card.cta, "string", `${locale}.${key}.cta`);
    }
  }
  for (const [code, status, errorClass, cardKey] of cases) {
    const thrown = Object.assign(new Error("fal refused"), { code });
    const normalized = normalizeGenerationFailure(thrown);
    let body: { error?: { code?: string; rawCode?: string; errorClass?: string } } | undefined;
    const res = {
      writableEnded: false, destroyed: false, headersSent: false,
      status() { return this; },
      json(value: unknown) { body = value as typeof body; return this; },
    };
    const seen = new Promise<{ data: Record<string, unknown>; envelope?: { error?: { code?: string }; terminal?: boolean } }>((resolve) => {
      const stop = subscribe((event) => {
        if (event.jobId !== `req-${code}` || event.event !== "error") return;
        stop();
        resolve({ data: event.data, envelope: event.envelope });
      });
    });
    writeNodeError(res as never, status, normalized.code as string, normalized.message, null, nodeErrorDetails(normalized, thrown), `req-${code}`);
    assert.equal(body?.error?.code, code);
    assert.equal(body?.error?.rawCode, code);
    assert.equal(body?.error?.errorClass, errorClass);
    const event = await seen;
    assert.equal(event.data.code, code);
    assert.equal(event.data.rawCode, code);
    assert.equal(event.data.errorClass, errorClass);
    assert.equal(typeof event.data.error, "string");
    assert.equal(event.envelope?.terminal, true);
    assert.equal(event.envelope?.error?.code, code);
    const parsed = parseSseErrorPayload({ ...event.data, envelope: event.envelope }, "Node generation failed");
    assert.equal(parsed.code, code);
    assert.equal(parsed.rawCode, code);
    assert.equal(parsed.errorClass, errorClass);
    const info = buildNodeErrorInfo(parsed);
    assert.equal(info.code, code);
    assert.equal(info.retryable, false);
    assert.equal(info.action, "fix-input");
    const dict = JSON.parse(readFileSync("ui/src/i18n/ko.json", "utf8")) as { errorCard: Record<string, { title: string }> };
    assert.equal(typeof dict.errorCard[cardKey].title, "string");
  }
});

test("fal operator faults and the three formerly wordless codes have a class, a status, a card and text in every locale", () => {
  const cases = [
    ["FAL_AUTH_REJECTED", 403, "MODEL_UNAVAILABLE", "falAccountLocked"],
    ["FAL_NOT_CONFIGURED", 403, "MODEL_UNAVAILABLE", "falAccountLocked"],
    ["FAL_LOOKUP_UNAUTHORIZED", 403, "MODEL_UNAVAILABLE", "falAccountLocked"],
    ["FAL_CONTENT_POLICY", 422, "CONTENT_REJECTED", "falContentPolicy"],
    ["FAL_START_TIMEOUT", 504, "PROVIDER_TIMEOUT", "falStartTimeout"],
    ["FAL_REPEATED_CHARGEABLE_FAILURE", 422, "CAPABILITY_UNSUPPORTED", "falRepeatedFailure"],
  ] as const;
  for (const [code, status, errorClass, cardKey] of cases) {
    assert.equal(PROVIDER_ERROR_MAP[code], errorClass, code);
    assert.equal(statusForErrorCode(code), status, code);
    assert.equal(errorCodes[code].cardKey, `errorCard.${cardKey}`, code);
    assert.notEqual(errorCodes[code].cta, "reauth", code);
  }
  for (const locale of ["ko", "en", "zh-Hans", "zh-Hant"]) {
    const dict = JSON.parse(readFileSync(`ui/src/i18n/${locale}.json`, "utf8")) as { errorCard: Record<string, { title?: string; body?: string; cta?: string }> };
    for (const key of ["falContentPolicy", "falStartTimeout", "falRepeatedFailure"]) {
      for (const field of ["title", "body", "cta"] as const) assert.equal(typeof dict.errorCard[key]?.[field], "string", `${locale}.${key}.${field}`);
    }
  }
});
