import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { NODE_STUDIO_COMMANDS } from "../ui/src/lib/nodeStudioCatalog.ts";
import { promptCommandData } from "../ui/src/lib/authModelNodes.ts";

/**
 * The node list has one prompt writer, MPW: the account (Codex, Claude, Grok) and the model are chosen inside the node. The palette,
 * the sidebar list, the handle-drag suggestions and the recent list all read this catalog, so none of them offers an account model node.
 */

test("the transform category holds MPW alone, and a new MPW node carries neither an account nor a switch", () => {
  assert.deepEqual(NODE_STUDIO_COMMANDS.filter((command) => command.category === "transform").map((command) => command.type), ["mpw"]);
  assert.equal(NODE_STUDIO_COMMANDS.some((command) => command.type.startsWith("auth-")), false);
  const mpw = NODE_STUDIO_COMMANDS.find((command) => command.type === "mpw")!;
  assert.deepEqual(mpw.createData(), { nodeType: "mpw" }, "the engine follows the global MPW setting until the node picks one");
  assert.deepEqual(promptCommandData("mpw"), { nodeType: "mpw" });
  for (const engine of ["codex", "claude", "grok"]) assert.equal(promptCommandData(`auth-${engine}`), null);
});

test("no dictionary keeps the account model node's words", () => {
  for (const locale of ["ko", "en", "zh-Hans", "zh-Hant"]) {
    const dictionary = JSON.parse(readFileSync(`ui/src/i18n/${locale}.json`, "utf8")) as { nodeStudio: { commands: Record<string, unknown> }; workflow: Record<string, unknown> };
    assert.deepEqual(Object.keys(dictionary.nodeStudio.commands).filter((key) => key.startsWith("auth-")), [], locale);
    for (const key of ["authNodeHelp", "addModelAria", "addModel", "accountConnected", "accountSignIn", "enabled", "bypassHint"]) assert.equal(dictionary.workflow[key], undefined, `${locale}: workflow.${key}`);
    assert.equal(typeof dictionary.workflow.mpwHelp, "string", locale);
  }
});
