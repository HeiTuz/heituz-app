import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";

/**
 * Everything a user can read from the i18n layer, collected in one place so the terminology gate and the dark-pattern contract
 * read the same text: the four JSON dictionaries, and every prose value of the `ui/src/i18n/*.ts` modules (the `Record<Locale, string>`
 * tables, the per-locale label objects and the per-locale `const ko = {...}` tables all end up as string values of an object literal).
 */

const root = new URL("../", import.meta.url).pathname;
export const I18N_LOCALES = ["ko", "en", "zh-Hans", "zh-Hant"] as const;
export type I18nLocale = (typeof I18N_LOCALES)[number];

export type UserText = {
  /** `json` for a dictionary leaf, `ts` for a value in an i18n TS module. */
  source: "json" | "ts";
  /** Locale of a dictionary leaf; a TS module value is addressed by file and line (its locale is the table it sits in). */
  locale: I18nLocale | null;
  /** Dotted key for a dictionary leaf; for a TS module the property path inside the module, e.g. `ko.title`. */
  key: string;
  /** Repo-relative file. */
  file: string;
  line: number;
  text: string;
};

/** Prose has a space or a Korean/Chinese character; a bare token (`"subscription"`, an id) is a value, not a sentence. */
export const isProseText = (text: string): boolean => /\s|[ㄱ-ㆎ가-힣一-鿿]/.test(text.trim());

function jsonLeaves(node: unknown, path: string[] = []): Array<[string, string]> {
  if (typeof node === "string") return [[path.join("."), node]];
  if (node === null || typeof node !== "object") return [];
  return Object.entries(node).flatMap(([key, value]) => jsonLeaves(value, [...path, key]));
}

/** Every string leaf of the four dictionaries, with its locale and dotted key. */
export function dictionaryText(): UserText[] {
  return I18N_LOCALES.flatMap((locale) => {
    const file = `ui/src/i18n/${locale}.json`;
    const dictionary: unknown = JSON.parse(readFileSync(join(root, file), "utf8"));
    return jsonLeaves(dictionary).map(([key, text]) => ({ source: "json" as const, locale, key, file, line: 0, text }));
  });
}

function propertyPath(node: ts.Node): string {
  const names: string[] = [];
  for (let cur: ts.Node | undefined = node; cur; cur = cur.parent) {
    if ((ts.isPropertyAssignment(cur) || ts.isPropertySignature(cur)) && cur.name) names.unshift(cur.name.getText().replace(/^["']|["']$/g, ""));
    else if (ts.isVariableDeclaration(cur)) names.unshift(cur.name.getText());
  }
  return names.join(".");
}

/** Whether a string literal sits where a user could read it: an object property value, an array element, or a return or argument expression. */
function isValuePosition(node: ts.StringLiteralLike): boolean {
  const parent = node.parent;
  if (ts.isPropertyAssignment(parent)) return parent.initializer === node;
  if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent) || ts.isLiteralTypeNode(parent)) return false;
  if (ts.isArrayLiteralExpression(parent)) return true;
  if (ts.isVariableDeclaration(parent)) return parent.initializer === node;
  if (ts.isCallExpression(parent) || ts.isReturnStatement(parent) || ts.isConditionalExpression(parent)) return true;
  if (ts.isBinaryExpression(parent)) return parent.operatorToken.kind === ts.SyntaxKind.PlusToken;
  if (ts.isAsExpression(parent) || ts.isSatisfiesExpression(parent) || ts.isParenthesizedExpression(parent)) return true;
  return false;
}

/** Every prose string value of one i18n TS module (a repo-relative or an absolute path). */
export function moduleText(file: string): UserText[] {
  const abs = resolve(root, file);
  const source = ts.createSourceFile(abs, readFileSync(abs, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const out: UserText[] = [];
  const visit = (node: ts.Node): void => {
    if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && isValuePosition(node) && isProseText(node.text)) {
      out.push({ source: "ts", locale: null, key: propertyPath(node), file: relative(root, abs), line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, text: node.text.trim() });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

/** The i18n TS modules (`ui/src/i18n/*.ts`), repo-relative and sorted. */
export function i18nModules(): string[] {
  const dir = join(root, "ui/src/i18n");
  return readdirSync(dir).filter((name) => /\.ts$/.test(name)).sort().map((name) => relative(root, join(dir, name)));
}

/** Prose values of every i18n TS module. */
export function i18nModuleText(): UserText[] {
  return i18nModules().flatMap(moduleText);
}

/** Everything a user reads from the i18n layer: the dictionaries and the TS modules. */
export function allI18nUserText(): UserText[] {
  return [...dictionaryText(), ...i18nModuleText()];
}
