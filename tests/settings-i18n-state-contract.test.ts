import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path: string) => readFileSync(path, "utf8");
const quota = read("ui/src/components/settings/QuotaCard.tsx");
const login = read("ui/src/components/settings/AccountLoginButton.tsx");
const apiKey = read("ui/src/components/ApiKeyInput.tsx");
const vertex = read("ui/src/components/VertexJsonInput.tsx");
const locales = ["en", "ko", "zh-Hant", "zh-Hans"].map((locale) => JSON.parse(read(`ui/src/i18n/${locale}.json`)));

describe("settings i18n state contract", () => {
  it("localizes every account-login phase and copied state", () => {
    for (const phase of ["starting", "waiting", "complete", "error"]) {
      assert.match(login, new RegExp(`state\\.phase === "${phase}"`), `AccountLoginButton missing the ${phase} phase`);
    }
    for (const key of ["startingLogin", "enterCode", "completeInBrowser", "retry", "copyLink", "copied", "waitingApproval", "useDeviceCode", "tryAgain"]) {
      assert.match(login, new RegExp(`settings\\.quota\\.${key}`), `AccountLoginButton missing ${key}`);
    }
    assert.match(quota, /settings\.quota\.codexNotLoggedIn/);
    for (const source of [quota, login]) assert.doesNotMatch(source, /Starting login|Enter this code|Waiting for approval|Switch failed|Try again|Not logged in/);
  });

  it("localizes API key and Vertex failure/configured branches", () => {
    for (const [source, label] of [[apiKey, "ApiKeyInput"], [vertex, "VertexJsonInput"]] as const) {
      assert.match(source, /settings\.apiKeys\.saveFailed/, `${label} missing save fallback`);
      assert.match(source, /settings\.apiKeys\.networkError/, `${label} missing network fallback`);
      assert.match(source, /settings\.apiKeys\.removeFailed/, `${label} missing remove fallback`);
      assert.doesNotMatch(source, /Failed to save|Network error|Failed to remove/);
    }
    assert.match(vertex, /settings\.apiKeys\.configuredReplace/);
    assert.doesNotMatch(vertex, /configured — click to replace/);
  });

  it("keeps every new settings key symmetric across locales", () => {
    for (const locale of locales) {
      for (const key of [
        "startingLogin", "enterCode", "completeInBrowser", "useDeviceCode", "retry", "copyLink", "copied", "waitingApproval", "tryAgain",
      ]) assert.equal(typeof locale.settings.quota[key], "string", `settings.quota.${key}`);
      for (const key of ["saveFailed", "networkError", "removeFailed", "configuredReplace"]) {
        assert.equal(typeof locale.settings.apiKeys[key], "string", `settings.apiKeys.${key}`);
      }
    }
  });
});
