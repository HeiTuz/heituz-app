import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  activeIdAfterMerge,
  mergeCandidates,
  pickedCandidates,
  selectionOfAll,
  supportedFiles,
  withSelection,
} from "../ui/src/components/promptImport/candidateTransitions.ts";

const c = (id: string, text = id) => ({ id, text });

describe("prompt import candidate transitions", () => {
  it("keeps only the files the importer reads, whatever the extension case", () => {
    const names = ["a.txt", "b.MD", "c.markdown", "d.png", "e.md.bak", "txt"].map((name) => ({ name }));
    assert.deepEqual(supportedFiles(names).map((file) => file.name), ["a.txt", "b.MD", "c.markdown"]);
    assert.deepEqual(supportedFiles([]), []);
  });

  it("adds a dropped file's candidates once and keeps the first copy of a repeated id", () => {
    const first = mergeCandidates([], [c("a"), c("b")]);
    const again = mergeCandidates(first, [c("b", "changed"), c("c")]);
    assert.deepEqual(again.map((x) => x.id), ["a", "b", "c"]);
    assert.equal(again[1]?.text, "b");
    assert.notEqual(again, first);
  });

  it("opens the first candidate only when none is open", () => {
    assert.equal(activeIdAfterMerge(null, [c("a"), c("b")]), "a");
    assert.equal(activeIdAfterMerge("b", [c("a"), c("b")]), "b");
    assert.equal(activeIdAfterMerge(null, []), null);
  });

  it("switches the selection without touching the previous set", () => {
    const none = new Set<string>();
    const one = withSelection(none, "a", true);
    assert.deepEqual([...one], ["a"]);
    assert.equal(none.size, 0);
    assert.deepEqual([...withSelection(one, "a", false)], []);
    assert.deepEqual([...withSelection(one, "b", false)], ["a"]);
    assert.deepEqual([...selectionOfAll([c("a"), c("b")])], ["a", "b"]);
    assert.equal(selectionOfAll([]).size, 0);
  });

  it("commits the selected candidates in list order", () => {
    const list = [c("a"), c("b"), c("c")];
    assert.deepEqual(pickedCandidates(list, new Set(["c", "a"])).map((x) => x.id), ["a", "c"]);
    assert.deepEqual(pickedCandidates(list, new Set()), []);
  });
});
