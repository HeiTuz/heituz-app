import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { build, stop } from "esbuild";

/**
 * The node studio copy keeps one shape in every language: a short noun name, a one-phrase
 * description with no full stop and no sentence ending, and a list heading built from the catalog's category and billing. These tests
 * check that shape only. The words themselves are not pinned.
 */

type Translate = (key: string, values?: Record<string, string | number>) => string;
type Group = { id: string; category: string; billing?: string; commands: Command[] };
type Command = { type: string; category: string; billing?: string; label: string; description: string };
type Ui = {
  NODE_STUDIO_COMMANDS: readonly Command[];
  commandText(t: Translate, command: Command, field: "label" | "description"): string;
  groupTitle(t: Translate, group: Group): string;
  groupCommands(commands: readonly Command[]): Group[];
};

const LOCALES = ["ko", "en", "zh-Hans", "zh-Hant"] as const;
type Locale = typeof LOCALES[number];

async function loadUi(): Promise<Ui> {
  const memory = (): Storage => {
    const values = new Map<string, string>();
    return { get length() { return values.size; }, key: (index) => [...values.keys()][index] ?? null, getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => { values.set(key, String(value)); }, removeItem: (key) => { values.delete(key); }, clear: () => values.clear() };
  };
  Object.assign(globalThis, { localStorage: memory(), sessionStorage: memory() });
  try {
    const result = await build({
      stdin: {
        resolveDir: fileURLToPath(new URL("../", import.meta.url)),
        contents: ["components/node-canvas/NodeCommandPalette.tsx", "lib/nodeStudioCatalog.ts", "lib/nodePaletteGroups.ts"].map((file) => `export * from './ui/src/${file}';`).join("\n"),
      },
      bundle: true, write: false, platform: "browser", format: "esm", logLevel: "silent", loader: { ".css": "empty" },
      define: { "import.meta.env": '{"DEV":false,"PROD":true,"MODE":"production","BASE_URL":"/"}', "process.env.NODE_ENV": '"production"' },
    });
    return await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0]!.text).toString("base64")}`) as Ui;
  } finally { stop(); }
}

function dictionary(locale: Locale): Record<string, unknown> {
  return JSON.parse(readFileSync(new URL(`../ui/src/i18n/${locale}.json`, import.meta.url), "utf8")) as Record<string, unknown>;
}

/** A translator over one locale's file; a missing key comes back as the key itself, as the app's own `t` does. */
function translator(locale: Locale): Translate {
  const root = dictionary(locale);
  return (key) => {
    let node: unknown = root;
    for (const part of key.split(".")) node = (node as Record<string, unknown> | undefined)?.[part];
    return typeof node === "string" ? node : key;
  };
}

function lookup(locale: Locale, key: string): unknown {
  let node: unknown = dictionary(locale);
  for (const part of key.split(".")) node = (node as Record<string, unknown> | undefined)?.[part];
  return node;
}

/** A sentence ends in a full stop, or in a polite Korean ending; a menu phrase does neither. */
function endsAsSentence(text: string): boolean {
  return /[.。!?！？]$/.test(text) || /(니다|해요|어요|에요|예요|세요|이에요|있어요|없어요)$/.test(text);
}
const separators = (text: string) => text.split(" · ").length;

describe("the node list copy", () => {
  it("has a name and a description for every node in all four languages", async () => {
    const { NODE_STUDIO_COMMANDS, commandText } = await loadUi();
    for (const locale of LOCALES) {
      const t = translator(locale);
      for (const command of NODE_STUDIO_COMMANDS) {
        for (const field of ["label", "description"] as const) {
          const text = commandText(t, command, field);
          assert.ok(text.trim() && !/^(node|nodeStudio)\./.test(text), `${locale} ${command.type} ${field} is missing`);
          // The catalog keeps an English fallback; a node whose words are not in the dictionary would show it in every language.
          if (locale !== "en" && field === "description") assert.notEqual(text, command.description, `${locale} ${command.type} description falls back to the English catalog text`);
        }
      }
    }
  });

  it("names a node in a few words and describes it in one phrase with no full stop or sentence ending", async () => {
    const { NODE_STUDIO_COMMANDS, commandText } = await loadUi();
    for (const locale of LOCALES) {
      const t = translator(locale);
      for (const command of NODE_STUDIO_COMMANDS) {
        const label = commandText(t, command, "label"), description = commandText(t, command, "description");
        assert.ok(!endsAsSentence(label), `${locale} ${command.type} label reads as a sentence: ${label}`);
        assert.ok(label.split(/\s+/).length <= 4, `${locale} ${command.type} label is longer than four words: ${label}`);
        assert.ok(!endsAsSentence(description), `${locale} ${command.type} description reads as a sentence: ${description}`);
        assert.ok(!description.includes("\n"), `${locale} ${command.type} description runs over a line`);
      }
    }
  });

  it("lists a description as the same number of parts in every language", async () => {
    const { NODE_STUDIO_COMMANDS, commandText } = await loadUi();
    for (const command of NODE_STUDIO_COMMANDS) {
      const parts = LOCALES.map((locale) => separators(commandText(translator(locale), command, "description")));
      assert.deepEqual([...new Set(parts)].length, 1, `${command.type} description parts differ by language: ${parts.join("/")}`);
    }
  });

  it("keeps the sidebar hints as phrases, not sentences", () => {
    for (const locale of LOCALES) {
      for (const key of ["nodeStudio.sidebar.node.dragHint", "nodeStudio.sidebar.help.intro", "nodeStudio.sidebar.help.tipSettings"]) {
        const text = lookup(locale, key);
        assert.equal(typeof text, "string", `${locale} ${key}`);
        assert.ok(!endsAsSentence(text as string), `${locale} ${key} reads as a sentence: ${text}`);
      }
    }
  });

  it("has the option labels the node shows in every language", () => {
    for (const locale of LOCALES) {
      for (const key of ["node.countLabel", "node.formatLabel", "node.slideWide", "quality.title", "workflow.account", "workflow.reasoningModel"]) {
        const text = lookup(locale, key);
        assert.ok(typeof text === "string" && text.trim() !== "", `${locale} ${key}`);
        assert.ok(!endsAsSentence(text as string) && (text as string).split(/\s+/).length <= 2, `${locale} ${key} is not a short label: ${text}`);
      }
    }
  });
});

describe("the node list headings", () => {
  it("make a generate heading from the category and the billing, and carry no billing in a node name", async () => {
    const { NODE_STUDIO_COMMANDS, commandText, groupCommands, groupTitle } = await loadUi();
    for (const command of NODE_STUDIO_COMMANDS) {
      if (command.category === "generate") assert.notEqual(command.billing, undefined, `${command.type}: a generate node names who pays`);
      if (command.billing !== undefined) assert.ok(command.category === "generate" || command.category === "split", `${command.type}: only a generate or split node has a billing`);
    }
    const generate = groupCommands(NODE_STUDIO_COMMANDS).filter((group) => group.category === "generate");
    assert.ok(generate.length >= 1 && generate.every((group) => group.billing), "a generate group is split by billing");
    for (const locale of LOCALES) {
      const t = translator(locale);
      for (const group of generate) {
        const billing = t(`nodeStudio.palette.billing.${group.billing}`);
        assert.equal(groupTitle(t, group), billing, `${locale} ${group.id}`);
      }
      for (const command of NODE_STUDIO_COMMANDS.filter((entry) => entry.billing)) {
        const billing = t(`nodeStudio.palette.billing.${command.billing}`);
        assert.ok(!commandText(t, command, "label").includes(`(${billing})`), `${locale} ${command.type}: the billing belongs to the heading, not to the name in brackets`);
      }
    }
  });

  it("draws the subscription group before the independent fal model group, and the split nodes in one group of their own after the generate groups", async () => {
    const { NODE_STUDIO_COMMANDS, groupCommands } = await loadUi();
    const ids = groupCommands(NODE_STUDIO_COMMANDS).map((group) => group.id);
    assert.deepEqual(ids.filter((id) => id.startsWith("generate")), ["generate-subscription", "generate-fal"]);
    assert.ok(ids.indexOf("generate-fal") < ids.indexOf("split") && ids.indexOf("split") < ids.indexOf("transform"), ids.join(","));
    const split = groupCommands(NODE_STUDIO_COMMANDS).find((group) => group.id === "split")!;
    assert.deepEqual(split.commands.map((command) => command.type), ["image-segment", "image-pick"], "the split node and the pick node that reads its list share one heading");
    const subscription = NODE_STUDIO_COMMANDS.find((command) => command.billing === "subscription")!;
    const fal: Command = { ...subscription, type: "fal-example", billing: "fal" };
    const withFal = groupCommands([fal, ...NODE_STUDIO_COMMANDS]).map((group) => group.id);
    assert.ok(withFal.indexOf("generate-subscription") >= 0 && withFal.indexOf("generate-subscription") < withFal.indexOf("generate-fal"), withFal.join(","));
    assert.deepEqual(groupCommands([fal]).map((group) => group.id), ["generate-fal"]);
  });

  it("has a billing heading word in every language", () => {
    for (const locale of LOCALES) {
      for (const billing of ["subscription", "fal", "kie", "cloud"]) {
        const text = lookup(locale, `nodeStudio.palette.billing.${billing}`);
        assert.ok(typeof text === "string" && text.trim() !== "", `${locale} billing.${billing}`);
      }
    }
  });

  it("is built the same way in the palette and in the sidebar list", () => {
    for (const file of ["NodeCommandPalette.tsx", "NodeLibraryPanel.tsx"]) {
      const source = readFileSync(new URL(`../ui/src/components/node-canvas/${file}`, import.meta.url), "utf8");
      assert.match(source, /groupCommands\(/, `${file} groups the list by the catalog`);
      assert.match(source, /groupTitle\(t, group\)/, `${file} titles a group from its category and billing`);
    }
  });
});
