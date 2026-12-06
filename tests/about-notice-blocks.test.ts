import assert from "node:assert/strict";
import test from "node:test";
import { splitNoticeBlocks, tokenizeNoticeLinks } from "../ui/src/lib/aboutNoticeBlocks.ts";

/** The notices screen hides fence marker lines and links plain URLs; the text between stays as the file has it. */

test("fence marker lines are dropped and the fenced text stays verbatim", () => {
  const body = "- Licence: MIT\n\n```\nCopyright (c) A\n\n  indented ## line\n```\n\nafter";
  assert.deepEqual(splitNoticeBlocks(body), [
    { kind: "prose", text: "- Licence: MIT" },
    { kind: "fence", text: "Copyright (c) A\n\n  indented ## line" },
    { kind: "prose", text: "after" },
  ]);
});

test("a longer fence keeps shorter fences inside it, and an unclosed fence runs to the end", () => {
  assert.deepEqual(splitNoticeBlocks("````\n```\ninner\n```\n````"), [{ kind: "fence", text: "```\ninner\n```" }]);
  assert.deepEqual(splitNoticeBlocks("~~~\nopen"), [{ kind: "fence", text: "open" }]);
});

test("URLs become links without trailing punctuation; other text is untouched", () => {
  assert.deepEqual(tokenizeNoticeLinks("- Source: https://github.com/HeiTuz/MPW."), [
    { kind: "text", text: "- Source: " },
    { kind: "link", text: "https://github.com/HeiTuz/MPW" },
    { kind: "text", text: "." },
  ]);
  assert.deepEqual(tokenizeNoticeLinks("no link"), [{ kind: "text", text: "no link" }]);
});
