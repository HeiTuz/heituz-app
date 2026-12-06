import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  BASIC_IMAGE_NODES, BASIC_IMAGE_TEMPLATE_ID, BASIC_IMAGE_TEMPLATE_VERSION, BUILT_IN_TEMPLATES, findTemplate,
} from "../shared/workflow/templates.ts";
import { BASIC_IMAGE_TEMPLATE, FORM_FIELDS, FORM_KEYS, FORM_NODES } from "../ui/src/lib/basicImageForm.ts";
import { formFieldLabel } from "../ui/src/lib/formFieldLabel.ts";

/**
 * The create form's list of template parameters lives in the renderer (the template module imports zod, which must stay out of
 * the bundle), so this is the check that the copy never drifts: same keys, same nodes, same parameter paths, one label each in
 * every language. A template that gains a parameter fails here until the form has it.
 */

const template = findTemplate(BASIC_IMAGE_TEMPLATE_ID)!;
const LOCALES = ["ko", "en", "zh-Hans", "zh-Hant"] as const;

test("the form's template is the built-in basic-image at the version the form was written for", () => {
  assert.equal(BUILT_IN_TEMPLATES.length, 1);
  assert.equal(BASIC_IMAGE_TEMPLATE.id, BASIC_IMAGE_TEMPLATE_ID);
  assert.equal(BASIC_IMAGE_TEMPLATE.version, BASIC_IMAGE_TEMPLATE_VERSION);
});

test("the form's keys, nodes and parameter paths are exactly what the template exposes", () => {
  assert.deepEqual(FORM_FIELDS.map(({ key, node, param }) => ({ key, node, param })),
    template.exposed.map(({ key, node, param }) => ({ key, node, param })));
  assert.deepEqual(FORM_FIELDS.map(({ key, node, param }) => ({ key, node, param })),
    template.workflow.exposed!.map(({ key, node, param }) => ({ key, node, param })), "the workflow's own list says the same");
  assert.equal(new Set(FORM_KEYS).size, FORM_KEYS.length);
  assert.equal(FORM_KEYS.length, 15);
});

test("the node ids are the template instance's fixed ids", () => {
  assert.deepEqual({ ...FORM_NODES }, { ...BASIC_IMAGE_NODES });
  assert.deepEqual(template.workflow.nodes.map((node) => node.id).sort(), Object.values(FORM_NODES).sort());
});

test("every field has a widget and a group", () => {
  for (const field of FORM_FIELDS) {
    assert.ok(field.widget && field.group, field.key);
  }
});

test("every key has a label in all four languages, and the label switch covers every key", () => {
  const dictionaries = LOCALES.map((locale) => JSON.parse(readFileSync(`ui/src/i18n/${locale}.json`, "utf8")) as { form: { field: Record<string, string> } });
  for (const key of FORM_KEYS) {
    assert.equal(formFieldLabel((path) => path, key), `form.field.${key}`, `the switch has ${key}`);
    for (const [index, dictionary] of dictionaries.entries()) {
      assert.ok(typeof dictionary.form.field[key] === "string" && dictionary.form.field[key]!.length > 0, `${LOCALES[index]} labels ${key}`);
    }
  }
  for (const [index, dictionary] of dictionaries.entries()) {
    assert.deepEqual(Object.keys(dictionary.form.field).sort(), [...FORM_KEYS].sort(), `${LOCALES[index]} has no label for a key the form does not have`);
  }
});
