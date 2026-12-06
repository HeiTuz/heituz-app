import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { valueText } from "../ui/src/lib/formFieldLabel.ts";

/**
 * The reasoning effort in the plan table, the restore table and the edit-again chips is the effort's name alone, in every
 * language. The settings screen's longer line ("Low — fastest...") separates name and explanation differently per language,
 * so the name has a key of its own instead of being cut out of that sentence.
 */

const LOCALES = ["ko", "en", "zh-Hans", "zh-Hant"] as const;
const EFFORTS = ["none", "low", "medium", "high", "xhigh", "max"] as const;
const dictionary = (locale: string) => JSON.parse(readFileSync(`ui/src/i18n/${locale}.json`, "utf8")) as Record<string, unknown>;
const lookup = (dict: Record<string, unknown>, key: string): string =>
  key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], dict) as string;

for (const locale of LOCALES) {
  test(`${locale}: the effort chip is the name, never the sentence that explains it`, () => {
    const dict = dictionary(locale);
    const t = (key: string) => lookup(dict, key) ?? key;
    for (const effort of EFFORTS) {
      const shown = valueText(t, "reasoningEffort", effort);
      assert.equal(shown, lookup(dict, `form.value.effort.${effort}`));
      assert.ok(shown.length > 0 && shown.length <= 6, `${locale} ${effort}: "${shown}" is a name`);
      assert.doesNotMatch(shown, /[—－]|--|,|，|、|。/, `${locale} ${effort}: no explanation in "${shown}"`);
      assert.ok(lookup(dict, `settings.reasoning.${effort}`).startsWith(shown), `${locale} ${effort}: the name is how the settings line begins`);
    }
  });
}
