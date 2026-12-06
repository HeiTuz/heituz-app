import fs from "node:fs";
import assert from "node:assert/strict";
import { test } from "node:test";

const cfg = fs.readFileSync("config.ts", "utf8");

test("config exposes oauth.maskedEditEnabled flag", () => {
  assert.match(cfg, /maskedEditEnabled/);
  assert.match(cfg, /IMGGEN2_OAUTH_MASKED_EDIT_ENABLED/);
});

// TODO(#31 STEP-0): re-enable when upstream mask wiring lands

