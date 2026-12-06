import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { UNKNOWN_CODES } from "../lib/engine/classify.ts";
import { guidanceKindOf, holdGuidance, type GuidanceKind } from "../ui/src/lib/holdGuidance.ts";
import { holdReasonText } from "../ui/src/lib/holdReason.ts";

/**
 * Why a request in doubt cannot be looked at again, and what the user does next. The ledger's reason codes decide the kind; the kind and
 * how the request is paid decide the words. Nothing here checks a sentence: the keys, the kinds and the four dictionaries are the contract.
 */

const root = new URL("../", import.meta.url).pathname;
const dictionary = (locale: string): Record<string, unknown> => JSON.parse(readFileSync(`${root}ui/src/i18n/${locale}.json`, "utf8"));
const LOCALES = ["ko", "en", "zh-Hans", "zh-Hant"] as const;
const lookup = (dict: Record<string, unknown>, key: string): unknown => key.split(".").reduce<unknown>((node, part) => (node && typeof node === "object" ? (node as Record<string, unknown>)[part] : undefined), dict);

/** The codes `lib/engine/recovery.ts` writes on an attempt it leaves `unknown` after a restart. */
const RECOVERY_UNKNOWN_CODES = ["ENGINE_RESTARTED_DURING_SUBMISSION", "ENGINE_RESTARTED_NOT_RECONCILABLE", "RECOVERY_FAILED", "ENGINE_COMMIT_EVIDENCE_MISSING"];

test("every code the ledger leaves unknown with, the restart codes and the Grok 5xx code, have a kind other than 'other'", () => {
  const recovery = readFileSync(`${root}lib/engine/recovery.ts`, "utf8");
  for (const code of RECOVERY_UNKNOWN_CODES) assert.ok(recovery.includes(`"${code}"`), `${code} is a code recovery.ts writes`);
  const codes = [...UNKNOWN_CODES, ...RECOVERY_UNKNOWN_CODES, "GROK_UPSTREAM_ERROR", "CANCELED_AFTER_SUBMIT", "JOB_TRACKING_TIMEOUT"];
  const missing = codes.filter((code) => guidanceKindOf(code, false) === "other");
  assert.deepEqual(missing, []);
  assert.equal(guidanceKindOf("SOMETHING_NEW", false), "other", "a code the app does not know still gets words");
  assert.equal(guidanceKindOf(null, false), "other");
});

test("a request that can be looked at again is sent to check again, whatever its code", () => {
  for (const code of [...UNKNOWN_CODES, null]) assert.equal(guidanceKindOf(code, true), "lookup");
});

test("the Grok request that stays on the list (unknown, nothing to ask about) is explained as sent-without-answer and pointed at the account", () => {
  const t = (key: string) => key;
  const guide = holdGuidance(t, { reasonCode: "GROK_UPSTREAM_ERROR", reconcilable: false, billing: "subscription" });
  assert.deepEqual([guide.kind, guide.why, guide.next], ["sentNoAnswer", "hold.guide.why.sentNoAnswer", "hold.guide.next.subscription"]);
  assert.equal(holdReasonText(t, "GROK_UPSTREAM_ERROR"), "hold.reason.upstream", "the reason line is not the generic 'other' any more");
  for (const code of RECOVERY_UNKNOWN_CODES) assert.notEqual(holdReasonText(t, code), "hold.reason.other", code);
});

test("the next step depends on how the request is paid, and only a request that can be looked at again is sent to check again", () => {
  const t = (key: string) => key;
  const next = (billing: string | undefined, reconcilable = false) => holdGuidance(t, { reasonCode: "NETWORK_FAILED", reconcilable, billing }).next;
  assert.equal(next("subscription"), "hold.guide.next.subscription");
  assert.equal(next("credits"), "hold.guide.next.credits");
  assert.equal(next("dev"), "hold.guide.next.dev");
  assert.equal(next(undefined), "hold.guide.next.generic");
  assert.equal(next("credits", true), "hold.guide.next.recheck");
});

test("with a language named, the credits next step says to check the balance in the settings' credits (the redesign's line), and the others are unchanged", () => {
  const t = (key: string) => key;
  const next = (billing: string | undefined, locale?: "ko" | "en" | "zh-Hans" | "zh-Hant") =>
    holdGuidance(t, { reasonCode: "NETWORK_FAILED", reconcilable: false, billing }, locale).next;
  assert.match(next("credits", "ko"), /설정의 크레딧에서 잔액/);
  assert.match(next("credits", "en"), /Credits in Settings/);
  assert.match(next("credits", "zh-Hans"), /设置的点数/);
  assert.match(next("credits", "zh-Hant"), /設定的點數/);
  assert.equal(next("subscription", "ko"), "hold.guide.next.subscription");
  assert.equal(next("credits"), "hold.guide.next.credits", "a caller that names no language keeps the dictionary's line");
});

test("every key the guidance can use exists in all four dictionaries", () => {
  const kinds: GuidanceKind[] = ["lookup", "sentNoAnswer", "timeout", "canceledAfterSend", "restarted", "resultGone", "providerUnnamed", "lookupFailed", "other"];
  const used = new Set<string>();
  const seen = (key: string) => { used.add(key); return key; };
  for (const billing of ["subscription", "credits", "dev", undefined]) {
    for (const reconcilable of [true, false]) {
      for (const code of [null, ...UNKNOWN_CODES, ...RECOVERY_UNKNOWN_CODES, "GROK_UPSTREAM_ERROR", "FAL_TASK_FAILED_OTHER", "CANCELED_AFTER_SUBMIT", "RESULT_COMMIT_FAILED"]) {
        holdGuidance(seen, { reasonCode: code, reconcilable, billing });
      }
    }
  }
  for (const code of [...UNKNOWN_CODES, ...RECOVERY_UNKNOWN_CODES, "GROK_UPSTREAM_ERROR"]) holdReasonText(seen, code);
  assert.ok(used.size >= kinds.length + 5, "the walk reached every kind and every billing");
  for (const locale of LOCALES) {
    const dict = dictionary(locale);
    const absent = [...used].filter((key) => typeof lookup(dict, key) !== "string");
    assert.deepEqual(absent, [], locale);
  }
});
