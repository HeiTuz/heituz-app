import tseslint from "typescript-eslint";

export default [{
  files: ["**/*.{ts,tsx}"],
  ignores: ["**/node_modules/**", "**/ios/**"],
  languageOptions: { parser: tseslint.parser },
  plugins: { "@typescript-eslint": tseslint.plugin },
  rules: {
    "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
    "@typescript-eslint/no-explicit-any": "error",
    "prefer-const": "error",
    "no-empty": "error",
    "max-lines-per-function": ["error", { max: 49, skipBlankLines: true, skipComments: true }],
  },
}];
