import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(root, path), "utf8");

test("ResultActions extends a video by filename through the singleton SSE channel", () => {
  // The video work (extend, edit) moved out of the row into a hook: the row and the menu only draw it.
  const source = read("ui/src/components/result/useVideoWork.ts");
  const stream = read("ui/src/lib/videoExtendStream.ts");
  assert.match(source, /import \{ videoExtensionOwner \} from "\.\.\/\.\.\/lib\/videoExtendStream"/);
  assert.match(stream, /import \{[^}]*subscribe[^}]*\} from "\.\/eventChannel"/s);
  assert.match(stream, /whenConnected\(\)\.then\(\(\) => \{\s*if \(epoch !== getLanAuthEpoch\(\)\) throw createLanAuthError\(epoch\);\s*if \(isLanSessionLocked\(\)\) throw createLanAuthError\(epoch - 1\);\s*return submitVideoExtend\(payload, signal\);/);
  assert.equal((stream.match(/return submitVideoExtend\(payload, signal\)/g) ?? []).length, 1);
  assert.match(source, /requestId: `vext_\$\{crypto\.randomUUID\(\)\}`/);
  assert.match(source, /sourceVideoId: item\.filename!/);
  assert.match(source, /const work = videoExtensionOwner\.start\(/);
  assert.match(source, /const done = await work/);
  assert.match(source, /useSyncExternalStore\(videoExtensionOwner\.subscribe, videoExtensionOwner\.getSnapshot\)/);
  // Unmounting releases the view's request; only a host that stays on the library screen can ask to keep it (see the e2e).
  assert.match(source, /useEffect\(\(\) => \(\) => \{[^}]*?if \(keepExtensionInLibrary && useAppStore\.getState\(\)\.uiMode === "library"\) return;\s*videoExtensionOwner\.releaseView\(\);\s*\}, \[keepExtensionInLibrary\]\)/s);
  assert.doesNotMatch(source, /videoUrl:\s*(?:item\.)?(?:url|image)\b/);
  assert.doesNotMatch(source, /fetch\("\/api\/video\/extend"[\s\S]*?\.catch\(\(\) => \{\}\)/);
});

test("ResultActions exposes pending, retry, cancellation, and immediate history insertion", () => {
  const work = read("ui/src/components/result/useVideoWork.ts");
  const items = read("ui/src/components/result/useResultExtras.tsx");
  const stream = read("ui/src/lib/videoExtendStream.ts");
  assert.match(items, /disabled: work\.extendState === "pending" \|\| work\.extendState === "tracking-expired"/);
  assert.match(items, /state === "error" \? t\("gallery\.retry"\)/);
  assert.match(stream, /cancelInflight\(payload\.requestId\)/);
  assert.match(work, /addHistoryItem\(toVideoHistoryItem\(done, item\)\)/);
  assert.match(items, /onSelect: work\.extend\b/);
});

test("a running extend or edit request: only its words are the status, the cancel button sits beside them, not inside", () => {
  const source = read("ui/src/components/result/useResultExtras.tsx");
  for (const [state, label] of [["extendState", "result.extend"], ["editState", "result.editVideo"]]) {
    const row = source.split("\n").find((line) => line.includes(`work.${state} === "pending"`) && line.includes("<Pending")) ?? "";
    assert.ok(row.includes(`t("${label}")`) && row.includes(`t("inflight.streaming")`), `${state}: its words are the name of the action and the streaming note`);
  }
  // The pending note is one status (the words) with the kit's button beside it.
  const pending = source.slice(source.indexOf("function Pending"));
  assert.match(pending, /<span className="result-actions__pending">\s*<span role="status">\{label\}<\/span>\s*<Button size="sm" onClick=\{cancel\}>/);
  assert.equal((pending.match(/role="status"/g) ?? []).length, 1, "one status, of the words");
});

test("video lineage is typed and preserved by refreshed history mapping", () => {
  const types = read("ui/src/types.ts");
  const historyApi = read("ui/src/lib/api-history.ts");
  const storeHelpers = read("ui/src/store/storeHelpers.ts");
  assert.match(types, /export type VideoLineage = \{/);
  assert.match(types, /videoLineage\?: VideoLineage \| null/);
  assert.match(historyApi, /videoLineage\?: import\("\.\.\/types"\)\.VideoLineage \| null/);
  assert.match(storeHelpers, /videoLineage: it\.videoLineage \?\? null/);
});
