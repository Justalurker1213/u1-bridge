"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.BRIDGE_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "u1-queue-"));
const { shouldRun } = require("../lib/queue_helper");

test("the upload queue helper runs only on Windows, for the main Bridge, unless turned off", () => {
  assert.equal(shouldRun("win32", {}, {}), true);
  assert.equal(shouldRun("linux", {}, {}), false);
  assert.equal(shouldRun("win32", { uploadQueueFix: false }, {}), false);
  assert.equal(shouldRun("win32", {}, { BRIDGE_PORT: "14321" }), false);
});

test("the release bundle includes the helper script", () => {
  assert.match(fs.readFileSync(path.join(__dirname, "..", "build.js"), "utf8"), /"queue-helper\.ps1"/);
});
