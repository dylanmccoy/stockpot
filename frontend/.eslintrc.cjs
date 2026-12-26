/* https://google.github.io/styleguide/tsguide.html
   ESLint config for the Google TypeScript Style Guide's enforceable rules.
   Prettier owns formatting; React Hooks adds framework-specific correctness. */
module.exports = {
  root: true,
  parser: "@typescript-eslint/parser",
  parserOptions: {
    ecmaVersion: 2022,
    sourceType: "module",
    ecmaFeatures: { jsx: true },
    project: "./tsconfig.eslint.json",
    tsconfigRootDir: __dirname,
  },
  env: { browser: true, es2022: true, node: true },
  plugins: ["@typescript-eslint"],
  extends: [
    "eslint:recommended",
    "plugin:@typescript-eslint/recommended",
    "plugin:react-hooks/recommended",
  ],
  rules: {
    // Google TypeScript Style Guide: language and source-code rules.
    "block-scoped-var": "error",
    eqeqeq: "error",
    "no-debugger": "error",
    "no-eval": "error",
    "no-restricted-properties": [
      "error",
      { object: "describe", property: "only" },
      { object: "it", property: "only" },
      { object: "test", property: "only" },
    ],
    "no-var": "error",
    "prefer-arrow-callback": "error",
    "prefer-const": "error",

    // Google TypeScript Style Guide: type-system rules.
    "@typescript-eslint/array-type": ["error", { default: "array-simple" }],
    "@typescript-eslint/ban-ts-comment": [
      "error",
      {
        "ts-check": false,
        "ts-expect-error": true,
        "ts-ignore": true,
        "ts-nocheck": true,
      },
    ],
    "@typescript-eslint/consistent-type-imports": [
      "error",
      { prefer: "type-imports", fixStyle: "inline-type-imports" },
    ],
    "@typescript-eslint/no-explicit-any": "error",
    "@typescript-eslint/no-floating-promises": "error",
    "@typescript-eslint/no-namespace": "error",
    "@typescript-eslint/no-unused-vars": [
      "error",
      { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
    ],

    // TypeScript resolves identifiers; the base rule misreads type-only names.
    "no-undef": "off",
    "no-empty": ["error", { allowEmptyCatch: true }],
  },
  overrides: [
    {
      files: ["src/platform/**/*.{ts,tsx}"],
      excludedFiles: ["src/platform/api.ts", "**/*.test.{ts,tsx}"],
      rules: {
        "no-restricted-syntax": [
          "error",
          {
            selector:
              ":matches(CallExpression[callee.name='fetch'], CallExpression[callee.property.name='fetch'])",
            message:
              "Use request or sessionFetch from ./api. They drop responses from an earlier sign-in.",
          },
        ],
      },
    },
    {
      files: ["src/platform/**/*.{ts,tsx}"],
      excludedFiles: [
        // The module itself, the app that owns the session, and meal drafts,
        // whose saves outlive the panel.
        "src/platform/usePanelRequest.ts",
        "src/platform/App.tsx",
        "src/platform/mealDrafts.ts",
        "**/*.test.{ts,tsx}",
      ],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            paths: ["./api", "../api"].map((name) => ({
              name,
              importNames: ["request"],
              message:
                "Use usePanelRequest. It owns idempotency keys, the submit lock, late replies and sign-out.",
            })),
          },
        ],
      },
    },
    {
      // A late reply must never move someone who has left the page.
      files: ["src/platform/**/*.{ts,tsx}"],
      excludedFiles: ["src/platform/pages/address.ts"],
      rules: {
        "@typescript-eslint/no-restricted-imports": [
          "error",
          {
            paths: [
              {
                name: "react-router-dom",
                importNames: ["useNavigate"],
                message: "Use useGo from pages/address.",
              },
            ],
          },
        ],
      },
    },
    {
      files: ["platform-e2e/**/*.ts"],
      excludedFiles: ["platform-e2e/keyboard.ts"],
      rules: {
        "no-restricted-syntax": [
          "error",
          {
            selector:
              "CallExpression[callee.property.name='press'][callee.object.property.name!='keyboard'] > Literal[value='Enter']",
            message:
              "Use pressEnter from ./keyboard. A key press does not wait for a disabled button and is lost.",
          },
          {
            selector: "CallExpression[callee.property.name='waitForTimeout']",
            message:
              "Wait for what the page shows. If time itself is under test, disable this line and say so.",
          },
          {
            selector:
              "CallExpression[callee.name='expect'] > AwaitExpression > CallExpression[callee.property.name=/^(textContent|innerText|inputValue|getAttribute|allTextContents|allInnerTexts|count|is(Visible|Hidden|Enabled|Disabled|Checked|Editable))$/]",
            message:
              "This reads the page once, maybe before it is ready. Use a check that waits, such as expect(locator).toHaveText() or expect.poll().",
          },
          {
            selector:
              "ExpressionStatement:has(:matches(CallExpression[callee.name='pressEnter'], CallExpression[callee.property.name='press'] > Literal[value=/^(Enter|Space)$/])) + ExpressionStatement > AwaitExpression > CallExpression[callee.object.property.name='keyboard'][callee.property.name=/^(press|type)$/]",
            message:
              "What Enter or Space opens may not have the focus yet, so this key is lost. First check what it opened, such as expect(item).toBeFocused().",
          },
          {
            selector:
              "ExpressionStatement:has(CallExpression[callee.property.name='ok'] > MemberExpression > AwaitExpression > Identifier) + ExpressionStatement CallExpression[callee.property.name=/^(reload|goto)$/]",
            message:
              "The reply is in, but the page has not used it yet, and what it does next can stop this. First check what the page shows after the reply.",
          },
        ],
      },
    },
  ],
  ignorePatterns: [
    "dist-platform/",
    "dist/",
    "node_modules/",
    "coverage/",
    "src/platform/apiSchema.d.ts", // npm run api:types writes it.
    "*.cjs",
  ],
};
