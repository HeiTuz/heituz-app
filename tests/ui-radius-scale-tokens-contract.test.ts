import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MANIFEST, RADIUS_LONGHANDS, SCALE, cssFiles, keyOf, normalize, postcss, radiusDecls, require, tsFiles } from "./_uiRadiusScale.ts";

// wp2: the scale-token, import and Tailwind half of the radius scale contract (the manifest, TS/TSX and raw-px checks are in
// ui-radius-scale-contract.test.ts).

test("each declaration carries exactly the mapped token and !important flag", () => {
  const byKey = new Map(radiusDecls().filter((d) => d.prop === "border-radius").map((d) => [keyOf(d), d]));
  for (const row of MANIFEST) {
    const decl = byKey.get(keyOf(row));
    assert.ok(decl, "missing declaration for " + keyOf(row));
    // Character-exact: a valid-but-wrong scale token on the right selector is the
    // failure mode a name-only check cannot see.
    assert.equal(decl!.value, row.expected, "wrong radius value at " + decl!.file + ":" + decl!.line);
    // postcss keeps !important out of decl.value, so comparing values alone would
    // let a deleted !important pass.
    assert.equal(decl!.important, row.important, "!important drifted at " + decl!.file + ":" + decl!.line);
  }
});

test("the eight scale tokens hold their values and are defined exactly once", () => {
  const definitions = new Map<string, { file: string; line: number; value: string; selector: string }[]>();
  for (const file of cssFiles()) {
    const root = postcss.parse(readFileSync(file, "utf8"), { from: file });
    root.walkDecls((decl) => {
      const prop = decl.prop.trim();
      if (!(prop in SCALE)) return;
      const list = definitions.get(prop) ?? [];
      list.push({
        file: normalize(file),
        line: decl.source?.start?.line ?? 0,
        value: decl.value.trim(),
        selector: (decl.parent as any)?.selector ?? "",
      });
      definitions.set(prop, list);
    });
  }
  for (const [token, expected] of Object.entries(SCALE)) {
    const list = definitions.get(token) ?? [];
    // Value-only assertions are bypassable by a scoped redefinition such as
    // .modal { --r-lg: 999px }, which leaves both :root and the manifest intact.
    assert.equal(list.length, 1, token + " must be defined exactly once, found " + list.length);
    assert.equal(list[0].file, "ui/src/index.css", token + " must live in ui/src/index.css");
    assert.equal(list[0].selector, ":root", token + " must be defined on the plain :root block");
    assert.equal(list[0].value, expected, token + " must stay " + expected);
  }
});

test("no radius longhand, vendor prefix, or @property registration exists", () => {
  // A prefixed longhand such as -webkit-border-top-left-radius overrides the
  // standard shorthand in Chrome (reproduced: border-radius 6px followed by
  // -webkit-border-top-left-radius 999px computes to 999px), and it appears in
  // neither the standard-longhand nor the prefixed-shorthand list. Strip the
  // prefix first, then compare against the standard names, so any current or
  // future vendor spelling of a radius longhand is refused.
  for (const decl of radiusDecls()) {
    const bare = decl.prop.replace(/^-(webkit|moz|ms|o)-/, "");
    assert.ok(
      !RADIUS_LONGHANDS.includes(bare),
      "radius longhand overrides the shorthand: " + decl.file + ":" + decl.line + " " + decl.prop,
    );
    assert.ok(
      bare === decl.prop,
      "prefixed radius overrides the shorthand: " + decl.file + ":" + decl.line + " " + decl.prop,
    );
  }
  for (const file of cssFiles()) {
    const root = postcss.parse(readFileSync(file, "utf8"), { from: file });
    root.walkAtRules("property", (rule) => {
      // @property initial-value can change the computed value while :root still
      // reads correct.
      assert.ok(
        !/^--r-/.test(rule.params.trim()),
        "@property must not register a radius token: " + normalize(file) + " " + rule.params,
      );
    });
  }
});

test("stylesheet imports stay inside the audited ui/src tree", () => {
  // The manifest only covers ui/src/**/*.css. An @import pointing at a URL or at
  // a path outside that tree would ship radius the contract never parsed.
  for (const file of cssFiles()) {
    const root = postcss.parse(readFileSync(file, "utf8"), { from: file });
    root.walkAtRules("import", (rule) => {
      const target = rule.params.trim().replace(/^(url\()?["']?/, "").replace(/["']?\)?$/, "");
      if (target === "tailwindcss") return; // package entry, resolved by the bundler
      assert.ok(
        target.startsWith("./") || target.startsWith("styles/"),
        "@import must stay inside ui/src: " + normalize(file) + " -> " + target,
      );
      assert.ok(
        !target.includes(".."),
        "@import must not escape ui/src: " + normalize(file) + " -> " + target,
      );
    });
  }
});

test("the HTML shell carries no radius of its own", () => {
  // index.html sits outside ui/src, so a <style> block or a style attribute there
  // would never reach the manifest.
  const html = readFileSync("ui/index.html", "utf8");
  const withoutFavicon = html.replace(/href="data:image\/svg\+xml[^"]*"/g, "");
  assert.ok(!/<style[\s>]/i.test(withoutFavicon), "index.html must not carry a <style> block");
  assert.ok(!/\sstyle=/i.test(withoutFavicon), "index.html must not carry inline style attributes");
  assert.ok(
    !/border[a-z-]*radius/i.test(withoutFavicon),
    "index.html must not declare radius outside the audited tree",
  );
  // A stylesheet link here would load CSS the manifest never parsed (audit
  // wp2c2-F3). The shell links fonts and an icon, never a stylesheet.
  assert.ok(
    !/rel\s*=\s*["\']stylesheet["\']/i.test(withoutFavicon),
    "index.html must not link a stylesheet outside the audited tree",
  );
});

test("the retired radius tokens and calc pattern are gone", () => {
  for (const file of cssFiles()) {
    const css = readFileSync(file, "utf8");
    const rel = normalize(file);
    assert.ok(!/--radius\b/.test(css), "--radius must not return: " + rel);
    assert.ok(!/--radius-(md|lg)\b/.test(css), "undefined --radius-* refs must not return: " + rel);
    assert.ok(!/--agent-r-(sm|md|lg)\b/.test(css), "agent-local radius scale must not return: " + rel);
    assert.ok(!/calc\(\s*var\(--r/.test(css), "calc offsets off the scale must not return: " + rel);
  }
});

test("every radius token reference resolves to a defined scale token", () => {
  const defined = new Set(Object.keys(SCALE));
  for (const decl of radiusDecls()) {
    for (const ref of decl.value.match(/--[a-zA-Z0-9-]+/g) ?? []) {
      assert.ok(defined.has(ref), "undefined radius token " + ref + " at " + decl.file + ":" + decl.line);
    }
  }
});

test("no Tailwind rounded utility generates radius outside the manifest", () => {
  // index.css pulls in Tailwind, so a rounded-* class would emit radius CSS the
  // source manifest never parsed (audit wp2c2-F3). Scanning raw source text also
  // failed on the word "rounded" in a comment or a sentence (audit wp2c3-F3), so
  // this reads className/class values out of the AST instead. None exist today.
  const ts = require("../ui/node_modules/typescript") as typeof import("typescript");
  const ROUNDED = /(^|\s)rounded(-(none|full|sm|md|lg|xl|2xl|3xl|[trbl][a-z]*(-[a-z0-9]+)?))?(\s|$)/;

  for (const file of tsFiles()) {
    const sourceFile = ts.createSourceFile(
      file,
      readFileSync(file, "utf8"),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    );
    const rel = normalize(file);
    const check = (value: string, where: string) => {
      assert.ok(
        !ROUNDED.test(value),
        "use the radius scale instead of a Tailwind rounded utility: " + rel + " (" + where + ")",
      );
    };
    const visit = (node: import("typescript").Node): void => {
      if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name) && /^class(Name)?$/.test(node.name.text)) {
        const initializer = node.initializer;
        if (initializer && ts.isStringLiteral(initializer)) check(initializer.text, "className");
        else if (initializer && ts.isJsxExpression(initializer) && initializer.expression) {
          // Covers template literals and conditional class assembly.
          for (const literal of initializer.expression.getText(sourceFile).match(/["'`]([^"'`]*)["'`]/g) ?? []) {
            check(literal.slice(1, -1), "className expression");
          }
        }
      }
      if (
        ts.isPropertyAssignment(node) &&
        (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) &&
        /^class(Name)?$/.test(node.name.text) &&
        ts.isStringLiteralLike(node.initializer)
      ) {
        check(node.initializer.text, "class property");
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }
});
