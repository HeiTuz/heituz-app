import { readFileSync } from "node:fs";
import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

const tsFiles = [
  "server.ts",
  "config.ts",
  "routes/**/*.ts",
  "lib/**/*.ts",
  "shared/**/*.ts",
  "cloud/**/*.ts",
  "bin/**/*.ts",
  "scripts/**/*.ts",
  "scripts/**/*.mts",
  "ui/src/**/*.{ts,tsx}",
];

const jsFiles = ["scripts/**/*.mjs", "desktop/**/*.{js,mjs,cjs}"];

// scripts/ui/astryx-allowlist.json is plan v2 2.2 (which astryx modules the app adopts); the modules it forbids are closed here too.
const astryxAllowlist = JSON.parse(readFileSync(new URL("./scripts/ui/astryx-allowlist.json", import.meta.url), "utf8"));
const astryxZonePatterns = [
  { group: astryxAllowlist.forbidden.core.map((name) => `@astryxdesign/core/${name}`).concat(astryxAllowlist.forbidden.core.map((name) => `@astryxdesign/core/${name}/**`)),
    message: "This astryx module is not adopted (plan v2 2.2, scripts/ui/astryx-allowlist.json)." },
  { group: ["@astryxdesign/core/internal", "@astryxdesign/core/internal/**"], message: "astryx internal modules are not public API." },
];
const astryxRootImport = { name: "@astryxdesign/core", message: "Import the component's own subpath (@astryxdesign/core/Button); the root barrel pulls in everything." };

const unusedVars = [
  "error",
  {
    args: "after-used",
    argsIgnorePattern: "^_",
    varsIgnorePattern: "^_",
    caughtErrors: "all",
    caughtErrorsIgnorePattern: "^_",
    destructuredArrayIgnorePattern: "^_",
    ignoreRestSiblings: true,
  },
];

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "server.js",
      "config.js",
      "lib/**/*.js",
      "shared/**/*.js",
      "routes/**/*.js",
      "bin/**/*.js",
      "ui/src/generated/**",
      "ui/src/theme/built/**",
      "scripts/ui/experiments/**",
      "desktop/dist/**",
      ".claude/**",
      "mobile/**",
    ],
  },
  {
    linterOptions: { reportUnusedDisableDirectives: "error" },
  },
  {
    files: [...tsFiles, ...jsFiles],
    extends: [js.configs.recommended],
    rules: {
      "no-unused-vars": unusedVars,
      "prefer-const": ["error", { ignoreReadBeforeAssign: true }],
      "no-empty": "warn",
      "no-useless-catch": "warn",
      "no-useless-assignment": "warn",
      "preserve-caught-error": "warn",
      // Sanitizers and YAML-shaped matchers spell out control ranges and indentation.
      "no-control-regex": "off",
      "no-regex-spaces": "off",
    },
  },
  {
    files: tsFiles,
    extends: [tseslint.configs.recommended],
    languageOptions: {
      parserOptions: {
        projectService: {
          allowDefaultProject: ["scripts/*.ts", "scripts/retouch/*.ts", "scripts/lib/*.d.mts"],
          maximumDefaultProjectFileMatchCount_THIS_WILL_SLOW_DOWN_LINTING: 12,
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "no-unused-vars": "off",
      "@typescript-eslint/no-unused-vars": unusedVars,
      "@typescript-eslint/no-explicit-any": "warn",
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "warn",
    },
  },
  {
    // The astryx design system is a Beta package: its imports stay in ui/src/theme (provider, theme) and ui/src/components/ui
    // (the wrappers screens use). tests/astryx-boundary-contract.test.ts holds the same line without depending on this config.
    files: ["ui/src/**/*.{ts,tsx}"],
    ignores: ["ui/src/theme/**", "ui/src/components/ui/**"],
    rules: {
      "no-restricted-imports": ["error", {
        patterns: [{
          group: ["@astryxdesign/*", "@astryxdesign/**", "@stylexjs/*"],
          message: "Import astryx only from ui/src/theme or ui/src/components/ui; screens use the wrappers in components/ui.",
        }],
      }],
      // no-restricted-imports does not look at import() calls in this ESLint version, so the lazy form is closed here.
      "no-restricted-syntax": ["error", {
        selector: "ImportExpression[source.value=/^@(astryxdesign|stylexjs)\\//]",
        message: "Import astryx only from ui/src/theme or ui/src/components/ui; screens use the wrappers in components/ui.",
      }],
    },
  },
  {
    // Inside the two allowed directories only the adopted modules may be imported (the contract test checks the allow side).
    files: ["ui/src/theme/**/*.{ts,tsx}", "ui/src/components/ui/**/*.{ts,tsx}"],
    ignores: ["ui/src/theme/built/**"],
    rules: { "no-restricted-imports": ["error", { paths: [astryxRootImport], patterns: astryxZonePatterns }] },
  },
  {
    // The StyleX runtime is only for the theme: the wrappers do not use xstyle (it needs the StyleX compiler).
    files: ["ui/src/components/ui/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": ["error", {
        paths: [astryxRootImport],
        patterns: [...astryxZonePatterns, { group: ["@stylexjs/*"], message: "xstyle and StyleX need the StyleX compiler; only ui/src/theme may import @stylexjs." }],
      }],
    },
  },
  {
    files: ["ui/src/**/*.{ts,tsx}"],
    plugins: { "react-hooks": reactHooks },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
    },
  },
  {
    files: ["server.ts", "config.ts", "routes/**", "lib/**", "cloud/**", "bin/**", "scripts/**", "desktop/**"],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    files: ["ui/src/**"],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    files: ["desktop/pages/**/*.js"],
    languageOptions: { sourceType: "script", globals: { ...globals.browser } },
  },
  {
    files: ["desktop/preload.cjs"],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    files: ["**/*.cjs"],
    languageOptions: { sourceType: "commonjs" },
  },
);
