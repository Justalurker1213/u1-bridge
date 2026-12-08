// Lint: `npm run lint` in bridge-node/ (lints the whole repo).
// - bridge-node: Node.js, CommonJS
// - bridge/web: plain browser scripts (no modules or build step: BambuStudio's
//   webview). They share globals across files, so no-undef is off there and
//   unused top-level functions are allowed (many are called from onclick="").
const path = require("path");
const fromBridge = (m) => require(require.resolve(m, { paths: [path.join(__dirname, "bridge-node")] }));
const js = fromBridge("@eslint/js");
const globals = fromBridge("globals");

module.exports = [
  { ignores: ["**/node_modules/**", "**/dist/**", "files/profiles/**", "files/web/dist/**"] },
  js.configs.recommended,
  {
    files: ["bridge-node/**/*.js", "eslint.config.js", "scripts/**/*.js"],
    languageOptions: { ecmaVersion: 2022, sourceType: "commonjs", globals: { ...globals.node } },
    rules: {
      "no-unused-vars": ["error", { args: "none", caughtErrors: "none" }],
      "no-empty": ["error", { allowEmptyCatch: true }],
    },
  },
  {
    files: ["files/web/**/*.js"],
    languageOptions: { ecmaVersion: 2017, sourceType: "script", globals: { ...globals.browser } },
    rules: {
      "no-undef": "off",
      "no-unused-vars": ["error", { vars: "local", args: "none", caughtErrors: "none" }],
      "no-empty": ["error", { allowEmptyCatch: true }],
      "no-redeclare": "error",
    },
  },
];
