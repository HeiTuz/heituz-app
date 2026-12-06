import assert from "node:assert/strict";
import { test } from "node:test";
import { previewLocalRequestAllowed } from "../lib/offlinePreview.ts";

test("preview can store an imported local reference while provider actions stay blocked", () => {
  assert.equal(previewLocalRequestAllowed("POST", "/api/history/import-local"), true);
  assert.equal(previewLocalRequestAllowed("POST", "/api/assets"), true);
  for (const path of ["/api/generate", "/api/node/generate", "/api/runs", "/api/mpw", "/api/grok/login", "/api/oauth/login"]) {
    assert.equal(previewLocalRequestAllowed("POST", path), false, path);
  }
  assert.equal(previewLocalRequestAllowed("DELETE", "/api/assets"), false);
});
