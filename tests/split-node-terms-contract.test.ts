import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

/**
 * The words the split nodes (Split Layers, Segment Image) and the pick node (Pick Result) are called by, in the four dictionaries. The nodes keep their own
 * names, one name for each, and the words that were once used for them are not used again: a node called one thing on its card and another in a message
 * about it reads as two nodes. The check reads the keys that talk about these nodes, by structure (the same name on the card as in the node list; no word of
 * the old list in those keys); it does not pin the sentences.
 */

const root = new URL("../", import.meta.url).pathname;
const LOCALES = ["en", "ko", "zh-Hans", "zh-Hant"] as const;
type Locale = (typeof LOCALES)[number];

function flat(node: unknown, path: string[] = []): Array<[string, string]> {
  if (typeof node === "string") return [[path.join("."), node]];
  if (node === null || typeof node !== "object") return [];
  return Object.entries(node).flatMap(([key, value]) => flat(value, [...path, key]));
}
const dictionary = (locale: Locale): Record<string, string> => Object.fromEntries(flat(JSON.parse(readFileSync(join(root, "ui/src/i18n", `${locale}.json`), "utf8"))));

/** The keys that name these nodes or speak of them: their own namespaces, their node-list entries, and the messages elsewhere that name them. */
const SPLIT_KEYS = /^(splitNode|pickNode|layersNode|segmentNode|layers)\.|^nodeStudio\.commands\.image-(layers|segment|pick)\.|^videoNode\.fail\.(splitNotRun|pickNotReady)$|^credits\.consent\.(privacy\.line4|transfer\.line1)$/;

/**
 * Words once used for these nodes and no longer: another name for the pick node ("선택 노드"), a bare "분할 노드" ("이미지 분할 노드" is the node's name), the English "segment separation" for the feature that is
 * Segment Image, the Chinese 分割块 / 分割塊 for a cut-out (it is 抠图 / 去背圖 now), and the two names for the source image and the library that the rest of the file does not use.
 */
const OLD_WORDS: Record<Locale, readonly RegExp[]> = {
  en: [/segment separation/i, /layers or segment node/i, /layers or cut-out node/i, /a layers node/i],
  ko: [/선택 노드/, /(?<!이미지 )분할 노드/, /세그먼트/],
  "zh-Hans": [/选择节点/, /(?<!图像)分割节点/, /分割块/, /源图像/, /素材库/],
  "zh-Hant": [/選擇節點/, /(?<!圖像)分割節點/, /分割塊/, /來源圖像/, /素材庫/],
};

for (const locale of LOCALES) {
  test(`${locale}: the keys that speak of the split and pick nodes use none of the old words`, () => {
    const hits = Object.entries(dictionary(locale)).filter(([key]) => SPLIT_KEYS.test(key))
      .flatMap(([key, text]) => OLD_WORDS[locale].filter((word) => word.test(text)).map((word) => `${key}: ${word}`));
    assert.deepEqual(hits, []);
  });
}

test("a node has one name: the title on its card is the name in the node list, in every language", () => {
  for (const locale of LOCALES) {
    const words = dictionary(locale);
    for (const [card, list] of [["segmentNode.title", "nodeStudio.commands.image-segment.label"], ["pickNode.title", "nodeStudio.commands.image-pick.label"]] as const) {
      assert.ok(words[card], `${locale} ${card}`);
      assert.equal(words[card], words[list], `${locale}: ${card} and ${list}`);
    }
  }
});

test("the three nodes have three different names, and the group they share is named once", () => {
  for (const locale of LOCALES) {
    const words = dictionary(locale);
    const names = ["layersNode.title", "segmentNode.title", "pickNode.title"].map((key) => words[key]);
    assert.equal(new Set(names).size, 3, locale);
    assert.ok(words["nodeStudio.palette.categories.split"], locale);
    assert.ok(!names.includes(words["nodeStudio.palette.categories.split"]), `${locale}: the group's name is not one node's name`);
  }
});

/**
 * The consent screen names the feature whose image leaves through the HeiTuz server: Segment Image goes from the cloud server to kie.ai with the operator's
 * key (cloud/segmentPort.ts). Split Layers runs on the user's own KIE key and never passes through the account, so the overseas-transfer and privacy lines
 * name the Segment Image node and not Split Layers. The check ties the two lines to the node's name; it does not pin the sentences.
 */
test("the consent lines about images sent through the server name Segment Image, not Split Layers", () => {
  const port = readFileSync(join(root, "cloud/segmentPort.ts"), "utf8");
  assert.match(port, /api\.kie\.ai/, "the cloud segment port is the one that calls kie.ai");
  for (const locale of LOCALES) {
    const words = dictionary(locale);
    for (const key of ["credits.consent.transfer.line1", "credits.consent.privacy.line4"]) {
      assert.ok(words[key].includes(words["segmentNode.title"]), `${locale} ${key} names ${words["segmentNode.title"]}`);
      assert.ok(!words[key].includes(words["layersNode.title"]), `${locale} ${key} does not name ${words["layersNode.title"]}`);
    }
  }
});
