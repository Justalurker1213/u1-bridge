"use strict";
/**
 * Bundle server.js, setup-wizard.js and assistant-worker.js with esbuild into dist/ so release ZIPs
 * run with zero `npm install` on user machines (offline-friendly & instant).
 */
const { build } = require("esbuild");
const path = require("path");
const fs = require("fs");

const OUT_DIR = path.join(__dirname, "dist");
const SRC_PKG = require("./package.json");
const RUNTIME_SCRIPTS = ["start-bridge.sh", "update-helper.sh", "update-helper.ps1", "queue-helper.ps1", "watchdog.ps1"];

fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(OUT_DIR, { recursive: true });

build({
  entryPoints: [
    path.join(__dirname, "server.js"),
    path.join(__dirname, "setup-wizard.js"),
    path.join(__dirname, "assistant-worker.js"),
  ],
  bundle: true,
  platform: "node",
  target: "node18",
  outdir: OUT_DIR,
  format: "cjs",
  banner: {
    js: `// U1 Bridge v${SRC_PKG.version} - Self-contained bundle\n`,
  },
  logLevel: "info",
}).then(() => {
  for (const name of RUNTIME_SCRIPTS) {
    const src = path.join(__dirname, name);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(OUT_DIR, name));
    }
  }

  const pkg = {
    name: SRC_PKG.name,
    version: SRC_PKG.version,
    description: SRC_PKG.description,
    main: "server.js",
    type: "commonjs",
    bundled: true,
    scripts: { start: "node server.js" },
  };
  fs.writeFileSync(path.join(OUT_DIR, "package.json"), JSON.stringify(pkg, null, 2) + "\n");

  console.log(`Bundle complete -> ${OUT_DIR} (v${SRC_PKG.version}, zero external dependencies)`);
}).catch((err) => {
  console.error("Build failed:", err);
  process.exit(1);
});
