import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { MANIFEST, keyOf, normalize, radiusDecls, require, tsFiles } from "./_uiRadiusScale.ts";

// wp2 (devlog/_plan/260831_ui_polish_round/010_wp2_radius_scale.md): the manifest, TS/TSX and raw-px half of the radius scale
// contract. The shared parsing helpers are in _uiRadiusScale.ts; the token, import and Tailwind checks are in
// ui-radius-scale-tokens-contract.test.ts.

test("the frozen manifest covers every border-radius declaration exactly once", () => {
  const decls = radiusDecls().filter((d) => d.prop === "border-radius");
  // WP12s adds exactly three inspected sign-in panel/input/button declarations; the update
  // indicator (ui/src/styles/update-indicator.css) adds five scale-token declarations; P5b S1 moves the
  // hold notice into ui/src/styles/hold.css and registers its two rows; S2 adds the plan dialog's action chip and
  // spend-ceiling input (ui/src/styles/run-plan-dialog.css); S3 adds the capability chip and facts panel
  // (ui/src/styles/capability-facts.css); S5 adds the rail badge, the hold sheet's close button and the home
  // account pill, connect cards and hold card (nav-rail.css, hold.css, home-cards.css); S7 adds the form's step cards, the
  // classic-route note and the MPW switch's small buttons (form-run.css); S8 adds the step bar's step card (form-run.css) and
  // the graph prompt node's state chip (workflow-node.css); S10 adds the edit-and-run-again panel, the restore dialog's preview, and
  // the "from result" and "original" pills (result-restore.css); S11 adds the MPW blocked notice (.mpw-blocked, form-run.css) and renames the
  // home connect pill's .home-connect__soon to .home-connect__action (home-cards.css), a net +1 row; S12 adds the "changed" badge (dirty-badge.css), the port shapes
  // (port-shapes.css) and the name field of the session and template questions (run-plan-dialog.css); S14 drops the five rows of the
  // removed home composer (.home-prompt), adds the rows the later steps left out (create header buttons, review row, workflow node,
  // settings shell, node preview meta and the studio home, whose raw px values are now scale tokens) and the MPW account cards;
  // the library screen drops the six rows of the gallery modal (the dialog box, its close button, and the segmented
  // favourite/group/scope filters that became selects) and adds the library tablist and its tab (library-workspace.css), a net -4;
  // the library's viewer view (library-viewer.css) adds seven: the view switch and its buttons, the previous/next buttons, the
  // strip's thumbnail and load-older cell, the details panel's close button and the shelf detail's delete button;
  // the canvas retouch panel (canvas-retouch.css) adds three: the preview layer, the panel, and one shared rule for its small controls; its manual brush adds one circular cursor. The library viewer's back button (library-viewer.css) adds one more; the library's phone grid (library-mobile-grid.css) adds three: the ring of a picked results tile and of a picked shelf tile and the check badge they share.
  // The About notices box (about-settings.css) adds one: a collapsible licence entry takes the settings card step, --r-lg.
  // The preset feed (preset-feed.css) adds six: the shared small button/search rule, the family chip, the tab strip and its tab,
  // the details dialog's picture frame and its prompt box. B3 adds the passive phone favourite marker.
  // R7 adds the retouch group's "changed" dot (canvas-retouch-groups.css).
  // A1 adds the InfoTip (i) button and its explanation panel (info-tip.css).
  // B6 adds the desktop settings block's text field, status dot, value box and restart notice (desktop-settings.css).
  // C1 adds the node sidebar's tab button and key cap (node-studio-shell.css).
  // B13 adds the phone bar's "More" sheet (nav-rail.css), its top corners.
  // B10 adds the photo-edit picker's continue card and file zone, one shared rule (photo-edit.css).
  // B11 adds the photo-edit editor's button (photo-edit.css).
  // G2 removes the library viewer's back-to-grid button (library-viewer.css).
  // C3 adds the node canvas's right-click menu and its items (node-studio-shell.css).
  // The external provider connection removal drops the reference-slot input (right-panel.css).
  // The styles screen (styles-studio.css) adds eight: the preview, its hint chip, the spinner, the photo circle, its default badge, the
  // small edit tools, the style swatch and the shared primary/secondary button; A7 adds the in-place model select's box.
  // The card news removal drops the 23 rows of its two stylesheets (card-news-layout.css, card-news-templates.css).
  // Talk-to-create stage 1 drops five agent rows (the slash menu, the context sub-tabs, the header's model-tab button and the two
  // letter badges) and adds three (agent-first-run.css: the example card, its account chip and the phone settings button).
  // The built-in style removal drops four: the "built-in" badge and the filter buttons (studio-home.css), the presets screen's tab strip and its tabs (preset-feed.css).
  // Talk-to-create stage 2 (the frame): 32 rows leave and 17 arrive, a net -15. Six of each are rows that only changed file with
  // their rules (the session spinner and the three tool-call rows to agent-tool-calls.css, the two video preview rows to
  // agent-stage.css). The other 26 belonged to what was removed (the thumbnail rail, the tools column and its tabs, the queue
  // panel/sheet/rows, the model and image sheets, the header's status badge, the phone top bar, the stage-1 phone settings button).
  // The other 11 are new: the header buttons, the run row's one action, the shared button rule without the removed selectors, the
  // conversation row's menu, the settings popover, its sheet form and its close button, the connect button of a locked composer,
  // the result area's actions, its viewer and the viewer's close button.
  // Talk-to-create stage 2 (the cards): the run row beside the composer leaves with its three rows (spinner, dot, action) and
  // agent-cards.css brings four (the progress and failure cards, the progress dot, their small buttons, a result in a card), a net +1.
  // The result actions row keeps its one row under a selector that also names the "more" menu's button.
  // Talk-to-create stage 2 (the phone): two rows leave (the unused typing dots, and the viewer, which covers the screen now and
  // has no corners) and one arrives (agent-viewer.css: the viewer's previous/next button), a net -1.
  // The decomposition nodes (split-node.css, and the layers settings in the inspector, node-inspector.css) add four: the picked file's check badge, the
  // status spinner, the mark before a problem or notice line (all pills), and the inspector's field box (--r-sm).
  // The render boundary's card (render-boundary.css) adds one: the box, --r-md; the whole-page card has no corners of its own.
  // The manifest is sharded by owning bundle and has no frozen length: the total (526 when it was split) is the sum of the shards.
  assert.ok(MANIFEST.length > 0, "the radius manifest shards are empty");
  assert.equal(decls.length, MANIFEST.length, "declaration count drifted from the manifest");

  const manifestKeys = new Set(MANIFEST.map(keyOf));
  assert.equal(manifestKeys.size, MANIFEST.length, "manifest keys must be unique");

  const seen = new Set<string>();
  for (const decl of decls) {
    const key = keyOf(decl);
    assert.ok(!seen.has(key), "duplicate declaration key: " + key);
    seen.add(key);
    assert.ok(manifestKeys.has(key), "border-radius not in the frozen manifest: " + decl.file + ":" + decl.line);
  }
  for (const row of MANIFEST) {
    assert.ok(seen.has(keyOf(row)), "manifest row no longer present in CSS: " + keyOf(row));
  }
});

test("TS and TSX carry exactly one allowlisted radius property", () => {
  // The earlier regex only matched double-quoted values, so borderRadius: '999px',
  // borderRadius: 999, a template literal, and WebkitBorderRadius all slipped past
  // (audit wp2c1-F1). Walk the TypeScript AST and key on the property NAME, which
  // makes the check independent of how the value is spelled.
  const ts = require("../ui/node_modules/typescript") as typeof import("typescript");
  // P7 removed QuotaCard's inline radius, so no TS/TSX file carries one any more; a new one must be added here on purpose.
  const ALLOWED = new Map<string, string>();
  // CSSOM injection assembles a stylesheet the postcss walk never sees. The one
  // permitted write is pinned by exact text, not by file: exempting the whole file
  // would let that same caret-measurement mirror add radius later (audit wp2c3-F1).
  // It copies font and box metrics and declares no radius.
  const CSS_WRITES_ALLOWED = new Map([[
    "ui/src/components/ElementMentionMenu.tsx",
    ['mirror.style.cssText += ";position:fixed;visibility:hidden;white-space:pre-wrap;overflow-wrap:break-word;top:0;left:-9999px;"'],
  ]]);
  const CSS_INJECTION_APIS = new Set(["insertRule", "addRule", "replaceSync"]);
  const cssWrites: { file: string; text: string }[] = [];
  // Third-party stylesheets the round does not own. @xyflow/react ships its own
  // radius (border-radius: 1px on the resize handle) and is not ours to restyle;
  // it is out of the manifest scope rather than a bypass of it.
  // The astryx core stylesheet is the same kind of exception: it is imported only by ui/src/theme/AstryxProvider.tsx (the
  // lazy provider chunk), and the app's radius scale reaches astryx through the generated theme, whose radius tokens are
  // all var(--r-*) (tests/astryx-theme-contract.test.ts), not through its own stylesheet.
  const VENDOR_CSS_ALLOWED = new Set(["@xyflow/react/dist/style.css", "@astryxdesign/core/astryx.css"]);
  const hits: { file: string; text: string }[] = [];

  const isRadiusName = (name: string) =>
    /^([A-Za-z]*[Bb]order[A-Za-z]*Radius)$/.test(name) || /^--r-/.test(name);

  for (const file of tsFiles()) {
    const source = readFileSync(file, "utf8");
    const rel = normalize(file);
    const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

    // Names this file declares as a stylesheet or style element. Reading the
    // annotation beats guessing from the identifier, which both misses aliases and
    // flags ordinary strings that happen to be named styleName (audit wp2c4-F1).
    const cssomNames = new Set<string>();
    const collectTypes = (node: import("typescript").Node): void => {
      if (ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isPropertyDeclaration(node)) {
        const typeText = node.type ? node.type.getText(sourceFile) : "";
        if (/CSSStyleSheet|HTMLStyleElement|StyleSheetList/.test(typeText) && ts.isIdentifier(node.name)) {
          cssomNames.add(node.name.text);
        }
      }
      // const x = document.styleSheets[0] carries no annotation, so the initializer
      // is what identifies it.
      if (ts.isVariableDeclaration(node) && node.initializer && ts.isIdentifier(node.name)) {
        if (/styleSheets|CSSStyleSheet|adoptedStyleSheets|createElement\(\s*["']style["']\s*\)/.test(node.initializer.getText(sourceFile))) {
          cssomNames.add(node.name.text);
        }
      }
      ts.forEachChild(node, collectTypes);
    };
    collectTypes(sourceFile);
    const isCssomReceiver = (receiver: string) =>
      cssomNames.has(receiver) || /styleSheets|CSSStyleSheet|adoptedStyleSheets/.test(receiver);

    const visit = (node: import("typescript").Node): void => {
      if (ts.isPropertyAssignment(node)) {
        let name = "";
        if (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) name = node.name.text;
        // { ["borderRadius"]: "999px" } carries the same meaning through a
        // computed key (audit wp2c2-F1).
        else if (ts.isComputedPropertyName(node.name)) {
          const key = node.name.expression;
          if (ts.isStringLiteral(key) || ts.isNoSubstitutionTemplateLiteral(key)) name = key.text;
        }
        if (isRadiusName(name)) hits.push({ file: rel, text: name + ": " + node.initializer.getText(sourceFile) });
      }
      // const borderRadius = "999px"; { borderRadius } is the shorthand form of the
      // same assignment and reaches the DOM identically.
      if (ts.isShorthandPropertyAssignment(node) && isRadiusName(node.name.text)) {
        hits.push({ file: rel, text: node.name.text + ": (shorthand)" });
      }
      // Any CSSOM entry point, regardless of where the CSS string was built. The
      // earlier text-proximity check missed a rule hoisted into a variable first
      // (audit wp2c2-F2), and a file-wide exemption let the allowlisted file inject
      // anything at all (audit wp2c3-F1), so the allowlist pins the exact text of
      // the one permitted write.
      //
      // insertRule, addRule, and replaceSync exist only on stylesheets, so they are
      // refused outright: a receiver-name heuristic is bypassed by any alias such as
      // const x = document.styleSheets[0] (audit wp2c4-F1). replace and textContent
      // collide with String.prototype.replace and ordinary element text, so those
      // two consult the declared CSSOM types collected above rather than guessing
      // from the receiver's name.
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const method = node.expression.name.text;
        const receiver = node.expression.expression.getText(sourceFile);
        if (CSS_INJECTION_APIS.has(method)) {
          cssWrites.push({ file: rel, text: node.getText(sourceFile).replace(/\s+/g, " ") });
        } else if (method === "replace" && isCssomReceiver(receiver)) {
          cssWrites.push({ file: rel, text: node.getText(sourceFile).replace(/\s+/g, " ") });
        }
        // A style element is the other way to install CSS, and naming it anything
        // defeats a receiver test, so the creation itself is what gets refused.
        if (
          method === "createElement" &&
          node.arguments.length > 0 &&
          ts.isStringLiteralLike(node.arguments[0]) &&
          node.arguments[0].text.toLowerCase() === "style"
        ) {
          cssWrites.push({ file: rel, text: node.getText(sourceFile).replace(/\s+/g, " ") });
        }
      }
      if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "CSSStyleSheet") {
        cssWrites.push({ file: rel, text: "new CSSStyleSheet()" });
      }
      // cssText always installs CSS. textContent and innerHTML are only a CSS sink
      // on a style element, which the declared-type set identifies.
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
        ts.isPropertyAccessExpression(node.left)
      ) {
        const sink = node.left.name.text;
        const receiver = node.left.expression.getText(sourceFile);
        if (sink === "cssText" || ((sink === "textContent" || sink === "innerHTML") && isCssomReceiver(receiver))) {
          cssWrites.push({ file: rel, text: node.getText(sourceFile).replace(/\s+/g, " ") });
        }
      }
      if (ts.isPropertyAccessExpression(node) && node.name.text === "adoptedStyleSheets") {
        cssWrites.push({ file: rel, text: node.getText(sourceFile).replace(/\s+/g, " ") });
      }
      // Stylesheets outside ui/src never reach the manifest. A bare specifier is a
      // package path, so joining it onto the importer's directory made
      // "evil-package/style.css" resolve inside ui/src and pass (audit wp2c4-F2).
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
        const target = node.moduleSpecifier.text;
        if (target.endsWith(".css")) {
          if (target.startsWith("./") || target.startsWith("../")) {
            const resolved = normalize(join(dirname(file), target));
            assert.ok(
              resolved.startsWith("ui/src/"),
              "CSS imports must stay inside ui/src: " + rel + " -> " + target,
            );
          } else {
            assert.ok(
              VENDOR_CSS_ALLOWED.has(target),
              "package CSS must be allowlisted: " + rel + " -> " + target,
            );
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);

    assert.ok(
      !/setProperty\(\s*["'`](--r-|border[a-zA-Z-]*radius)/i.test(source),
      "radius must not be set from script: " + rel,
    );
  }

  const allowedWrites = [...CSS_WRITES_ALLOWED.values()].reduce((n, list) => n + list.length, 0);
  assert.equal(
    cssWrites.length,
    allowedWrites,
    "unexpected CSS injection in TS/TSX: " + JSON.stringify(cssWrites),
  );
  for (const write of cssWrites) {
    const permitted = CSS_WRITES_ALLOWED.get(write.file) ?? [];
    assert.ok(
      permitted.includes(write.text),
      "CSS injection not allowlisted in " + write.file + ": " + write.text,
    );
  }
  assert.equal(hits.length, ALLOWED.size, "unexpected radius properties in TS/TSX: " + JSON.stringify(hits));
  for (const hit of hits) {
    assert.equal(ALLOWED.get(hit.file), hit.text, "radius property not allowlisted in " + hit.file);
  }
});

test("no raw px or bare-number radius survives in CSS", () => {
  for (const decl of radiusDecls()) {
    if (decl.prop !== "border-radius") continue;
    const allowed = /^(0|inherit|[\d.]+%|(\d+(\.\d+)?% ?)+|0 0 0 0)$/.test(decl.value) || decl.value.includes("var(--r-");
    assert.ok(allowed, "off-scale radius value at " + decl.file + ":" + decl.line + ": " + decl.value);
    assert.ok(
      !/(^|\s)\d+(\.\d+)?px/.test(decl.value),
      "raw px radius at " + decl.file + ":" + decl.line + ": " + decl.value,
    );
  }
});
