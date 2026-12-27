"use strict";
// Code inside page.evaluate() runs in the Device tab, where these exist:
/* global document, window, switchTab, showPrinterConfig, closePrinterConfig */
/**
 * Browser tests of the Device tab (real Chrome, real Bridge, fake printer).
 * Uses the installed Google Chrome (GitHub's runners have it); skipped where
 * there is none. Run with `npm run test:browser`.
 */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { startFakeMoonraker } = require("../e2e/fake-moonraker");
const { startBridge, sampleGcode, slicerUpload } = require("../e2e/helpers");
const { fakeStudio } = require("../e2e/fake-studio");

const CHROME = ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"].find((p) => fs.existsSync(p));

async function openDeviceTab(t, env = {}) {
  const { chromium } = require("playwright-core");
  const printer = await startFakeMoonraker();
  const bridge = await startBridge({ moonrakerPort: printer.port, env });
  const browser = await chromium.launch({ executablePath: CHROME, args: ["--no-proxy-server"] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  page.on("dialog", (d) => { errors.push("unexpected dialog: " + d.message()); d.dismiss(); });
  // No GitHub calls from tests
  await page.route("**/api/bridge/check_update.js*", (r) => r.fulfill({ contentType: "application/javascript",
    body: `${new URL(r.request().url()).searchParams.get("cb")}({"current":"1.0.0","latest":"1.0.0","newer":false,"canInstall":true,"local":true,"update":{"state":"idle"}});` }));
  await page.goto(bridge.base + "/", { waitUntil: "domcontentloaded" });
  t.after(async () => { await browser.close(); await bridge.stop(); await printer.close(); });
  return { page, printer, bridge, errors };
}

test("every tab and dialog opens without script errors", { skip: !CHROME && "no Chrome installed" }, async (t) => {
  const { page, errors } = await openDeviceTab(t);
  await page.waitForFunction(() => document.getElementById("connStatus").textContent === "Online", null, { timeout: 15000 });
  for (const tab of ["assistant", "debug", "gcvt", "spools", "about", "device"]) {
    await page.evaluate((x) => switchTab(x), tab);
    await page.waitForTimeout(300);
  }
  await page.evaluate(() => showPrinterConfig());
  await page.evaluate(() => closePrinterConfig());
  assert.match(await page.textContent("#t0Val"), /°C/);
  assert.deepStrictEqual(errors, []);
});

test("slicer upload → Confirm Print maps used filaments → print starts", { skip: !CHROME && "no Chrome installed" }, async (t) => {
  const { page, printer, bridge, errors } = await openDeviceTab(t);
  await page.waitForTimeout(1500);
  await slicerUpload(bridge.base, "benchy.gcode", sampleGcode());
  await page.waitForSelector(".modal-map-row", { timeout: 15000 });
  const rows = await page.$$eval(".modal-map-row", (r) => r.map((e) => e.innerText.replace(/\s+/g, " ").trim()));
  assert.strictEqual(rows.length, 2, "only the filaments the G-code prints with: " + rows.join(" | "));
  assert.match(rows[0], /^#1 PLA → Toolhead 1: PLA \(Matte\)/);
  assert.match(rows[1], /^#3 PETG → Toolhead 3: PETG \(HF\)/);
  await page.click("button.modal-btn-print");
  await page.waitForFunction(() => !document.querySelector(".modal-map-row") || /Print started/.test(document.body.innerText), null, { timeout: 15000 });
  assert.ok(printer.calls.rpc.some((c) => c.method === "printer.print.start"), "print started");
  assert.deepStrictEqual(printer.calls.scripts.filter((s) => /EXTRUDER/.test(s)), [
    "SET_PRINT_EXTRUDER_MAP CONFIG_EXTRUDER=0 MAP_EXTRUDER=0",
    "SET_PRINT_EXTRUDER_MAP CONFIG_EXTRUDER=2 MAP_EXTRUDER=2",
    "SET_PRINT_USED_EXTRUDERS EXTRUDERS=0,2",
  ]);
  assert.deepStrictEqual(errors, []);
});

test("Device tab renders dark mode when BambuStudio dark_color_mode is enabled", { skip: !CHROME && "no Chrome installed" }, async (t) => {
  const bambuDir = fs.mkdtempSync(path.join(os.tmpdir(), "bambu-browser-dark-"));
  fs.writeFileSync(path.join(bambuDir, "BambuStudio.conf"), JSON.stringify({ app: { dark_color_mode: "1" } }));
  t.after(() => fs.rmSync(bambuDir, { recursive: true, force: true }));
  const { page, errors } = await openDeviceTab(t, { BRIDGE_BAMBU_CONFIG_DIR: bambuDir });
  const theme = await page.evaluate(() => document.documentElement.getAttribute("data-theme"));
  const bg = await page.evaluate(() => window.getComputedStyle(document.body).backgroundColor);
  assert.strictEqual(theme, "dark");
  assert.strictEqual(bg, "rgb(24, 25, 28)");
  assert.deepStrictEqual(errors, []);
});

test("the top-bar theme toggle switches light/dark and is kept after a reload", { skip: !CHROME && "no Chrome installed" }, async (t) => {
  const bambuDir = fs.mkdtempSync(path.join(os.tmpdir(), "bambu-browser-toggle-"));
  fs.writeFileSync(path.join(bambuDir, "BambuStudio.conf"), JSON.stringify({ app: { dark_color_mode: "0" } }));
  t.after(() => fs.rmSync(bambuDir, { recursive: true, force: true }));
  const { page, errors } = await openDeviceTab(t, { BRIDGE_BAMBU_CONFIG_DIR: bambuDir });
  const theme = () => page.evaluate(() => document.documentElement.getAttribute("data-theme"));
  await page.waitForSelector("#themeBtn svg");
  assert.strictEqual(await theme(), "light");
  assert.strictEqual(await page.getAttribute("#themeBtn", "title"), "Switch to dark mode");

  await page.click("#themeBtn");
  assert.strictEqual(await theme(), "dark");
  assert.strictEqual(await page.getAttribute("#themeBtn", "title"), "Switch to light mode");
  await page.waitForTimeout(500); // let the Bridge save it
  await page.reload({ waitUntil: "domcontentloaded" });
  assert.strictEqual(await theme(), "dark");

  await page.click("#themeBtn");
  assert.strictEqual(await theme(), "light");
  assert.deepStrictEqual(errors, []);
});

test("Assistant: orientations, use one, untick a change, results go stale with the plate", { skip: !CHROME && "no Chrome installed" }, async (t) => {
  const studio = fakeStudio();
  t.after(() => studio.remove());
  const { page, errors } = await openDeviceTab(t, studio.env);
  await page.click('.nav-item[data-tab="assistant"]');
  await page.waitForSelector("text=No model found");
  const dir = studio.autosave();
  await page.waitForSelector("#asObject", { timeout: 10000 });
  assert.deepStrictEqual(await page.$$eval("#asObject option", (o) => o.map((x) => x.textContent)), ["bracket.stl", "second & <b>.stl"]);

  await page.click("#asCheckBtn");
  await page.waitForSelector("#asResults .as-tick");
  assert.ok(await page.$eval("#asResults img", (i) => i.decode().then(() => i.naturalWidth > 100)));
  assert.strictEqual(await page.locator("#asProjectBtn").count(), 1);
  // Each click redraws the list
  const ticked = page.locator("#asResults .as-tick input:checked");
  while (await ticked.count()) await ticked.first().click();
  assert.strictEqual(await page.locator("#asProjectBtn").count(), 0, "nothing to change, nothing to open");

  await page.click("#asOrientBtn");
  await page.waitForSelector("#asOrientations .as-option");
  await page.click("#asOrientations .as-option button");
  await page.waitForFunction(() => /turned/.test((document.querySelector("#asResults h3") || {}).textContent));
  assert.strictEqual(await page.locator("#asProjectBtn").count(), 1);

  fs.utimesSync(path.join(dir, ".3mf"), new Date(), new Date(Date.now() + 5000));
  await page.waitForSelector("#asStale", { timeout: 10000 });
  assert.deepStrictEqual(errors, []);
});
