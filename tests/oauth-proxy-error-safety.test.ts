import { test } from "node:test";
import assert from "node:assert/strict";
import { parseOpenAIErrorBody } from "../lib/oauthProxy.ts";

test("OpenAI error body parser ignores malformed and preserves fields", () => {
  assert.equal(parseOpenAIErrorBody("not json"), null);
  assert.deepEqual(
    parseOpenAIErrorBody(JSON.stringify({
      error: {
        message: "Invalid request",
        type: "invalid_request_error",
        param: "size",
        code: "invalid_value",
      },
    })),
    {
      message: "Invalid request",
      type: "invalid_request_error",
      param: "size",
      code: "invalid_value",
    },
  );
});
