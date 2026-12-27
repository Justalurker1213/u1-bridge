# Developing U1 Bridge

How the pieces fit together, how to run and test them, and the rules that keep things working on Windows, Linux and inside BambuStudio. For past bugs and why things are the way they are, see the numbered entries in [traps.md](../traps.md) (symptom → cause → fix).

## The pieces

```
BambuStudio ── print_host = http://127.0.0.1:13628 ──> Bridge (Node.js) ──> Moonraker / Klipper on the U1
     │                                                    │
     └── Device tab (built-in browser) ── WebUI ──────────┘
```

| Part | Where | What it does |
|---|---|---|
| Profiles | `files/profiles/` | `Snapmaker.json` and `Snapmaker/` printer, process and filament presets copied into BambuStudio's `resources/profiles` |
| Bridge | `bridge-node/` | Receives BambuStudio's uploads, talks to the printer, serves the Device tab |
| Device tab | `files/web/` | The control panel BambuStudio shows for the U1 (`webui.html`, `js/`, `css/`); Spools page; Convert tab |
| Installers | `install.bat`, `uninstall.bat`, `install.sh`, `uninstall.sh`, `files/scripts/` | Copy profiles and the Bridge, set BambuStudio's print host, set up auto-start |
| Updater | `bridge-node/updater.js`, `update-helper.ps1/.sh` | Check for updates / Update now (see below) |

### A print, end to end

1. BambuStudio uploads the G-code to `POST /api/files/local` with `print=true` (`routes/print.js`).
2. The Bridge moves BambuStudio's config block to the end of the file (Moonraker only looks there), uploads it to the printer and keeps a copy in memory. The "Sending to Printer" dialog follows `upload_progress` events.
3. The upload becomes the **pending print**, and every open Device tab gets a `pending_print` event. The Device tab asks `print_plan.js` which filaments the G-code really prints with (scanned from the file, not Moonraker's metadata, which can lag; traps.md #168) and shows **Confirm Print**.
4. Confirm sends `confirm_print.js` with the options and `extruder_map_table`. `lib/print_jobs.js` `startPrintWithOptions()`:
   - rewrites the G-code once if the build plate or Spoolman temperatures change it;
   - sends all `SET_PRINT_EXTRUDER_MAP` lines plus `SET_PRINT_USED_EXTRUDERS` as one script, then reads `print_task_config.extruder_map_table` back and refuses to start if the map didn't take;
   - `SET_PRINT_PREFERENCES`, then `printer.print.start`;
   - reports each step as `print_start_progress`.
5. Spoolman tracking (`spoolman.js`) records usage per toolhead when the print ends.

There is no separate pop-up window: confirmation is always in the Device tab.

## Code layout

### Bridge (`bridge-node/`)

`server.js` only wires things up: request guard, middleware, routes (the Moonraker catch-all last), WebSocket, listen.

| `lib/` | |
|---|---|
| `paths.js` | Version (from `package.json`), port, config and web folders |
| `log.js` | `bridge.log` (rotated at 10 MB) and the Debug tab's recent lines |
| `config.js` | `bridge_config.json`; `printerConfig` is one shared object, updated in place |
| `printer.js` | Moonraker: fetch with timeouts and keep-alive, one-shot JSON-RPC (`callMoonrakerJsonRpc` waits for its own reply id), `sendGcode` |
| `print_jobs.js` | Upload progress, the pending print, `startPrintWithOptions`, G-code cache and rewrite |
| `http.js` | `sendJsonp`, `requireLocal`, the streaming Moonraker proxy |
| `websocket.js` | The Device tab's WebSocket, passed through to Moonraker (keep the frame type, traps.md #171) |
| `events.js` | `notifyWebui(event, data)` to every open Device tab |
| `queue_helper.js` | Windows: runs `queue-helper.ps1`, which works around BambuStudio 02.09.02 freezing on the first upload (traps.md #174) |
| `assistant.js` | The Assistant page's jobs, one at a time in a worker thread (`assistant-worker.js`), and copies of the open plate |
| `spool_tracker.js`, `system.js` | The Spoolman tracker instance, opening URLs/folders |

`routes/` has one file per area: `pages`, `connection`, `print`, `camera`, `debug`, `update`, `filament_sync`, `spoolman`, `gcode` (Convert tab), `assistant`, `moonraker` (everything else goes to the printer).

Feature modules at the top level: `spoolman.js`, `plate.js`, `filament_temps.js`, `filament_sync.js`, `gcode_convert.js`, `updater.js`, `upload_status.js`, `security.js`, `netUtils.js`, `setup-wizard.js`.

`slicer/` is the Assistant's engine: `open_plate.js` reads BambuStudio's autosave (traps.md #175), `mesh.js` reads 3mf files, `analyze.js` and `orient.js` measure the model, `advice.js` turns that into findings and settings, `render.js` draws the pictures, `project.js` writes changed copies, `studio.js` finds and runs BambuStudio, `presets.js` and `filament.js` handle profiles. `settings.json` lists BambuStudio's settings with their types and limits. `BRIDGE_BAMBU_STUDIO` points to another BambuStudio program, `BRIDGE_BAMBU_CONFIG_DIR` to another settings folder.

### Device tab (`files/web/`)

Plain scripts, no modules and no build step, loaded in this order by `webui.html`: `js/strings.js` (all text; `t(key)` and `data-i18n` attributes), `core.js` (JSONP helpers, escaping), `device.js`, `print-dialog.js`, `updates.js`, `status.js`, `settings.js`, `assistant.js`, and `main.js` last (the only code that runs at load). They share globals, so a function can be used from any later file and from `onclick=""`. Styles are in `css/webui.css`. `gcvt.js/.css` is the Convert tab, `assistant.css` belongs to the Assistant page, `device_extras.js` the extra controls, `spoolman.html` the Spools page.

## Rules

- **JSONP, not fetch.** BambuStudio's built-in browser blocks fetch/XHR, so the Device tab calls `/api/.../name.js?cb=…` through `<script>` tags (`bridgeGET` / `bridgePOST`). Every such endpoint replies with `sendJsonp(req, res, data)`. Callback names must be identifiers (checked in `server.js`). Use relative URLs.
- **Don't change endpoint paths or JSON shapes** without updating every caller: the Device tab and the updater of already-installed versions.
- **Escape everything** put into HTML: `escHtml()` in the browser, `escapeHtml()` on the server. Colors go through `hex6()`.
- **Settings and actions on this computer are local-only:** wrap them with `requireLocal()`. Printing and the Device tab stay available to remote devices.
- **G-code sent to the printer is built from validated values only** (`security.js`).
- **Windows PowerShell 5.1:** no `?.`, `??`, ternaries or other PowerShell 7 syntax. `update-helper.ps1`, `queue-helper.ps1` and `watchdog.ps1` must stay ASCII (5.1 reads BOM-less files as ANSI). `.bat` files are CRLF (the release script converts them).
- **One printer config object:** never reassign `printerConfig`, change its properties.
- Plain English in the UI; say what happens and what to do, not internal names.

## Running and testing

```bash
cd bridge-node
npm install
npm run lint          # ESLint for the Bridge and the Device tab (config in the repo root)
npm test              # unit tests (test/*.test.js)
npm run test:e2e      # real Bridge against a fake printer (test/e2e)
npm run test:browser  # Device tab in Chrome (test/browser; skipped without Chrome)
```

Run a Bridge against the fake printer to try the UI without a U1:

```bash
node test/e2e/fake-moonraker.js 17125          # fake printer on :17125
mkdir -p /tmp/bridge-dev && echo '{"host":"127.0.0.1","port":17125}' > /tmp/bridge-dev/bridge_config.json
BRIDGE_PORT=14000 BRIDGE_CONFIG_DIR=/tmp/bridge-dev node server.js
# open http://127.0.0.1:14000
```

`BRIDGE_PORT` and `BRIDGE_CONFIG_DIR` let you run an isolated Bridge instance for testing. The fake printer can reject or ignore filament maps (`startFakeMoonraker({ rejectMap: true })`) to test failure paths.

CI (`.github/workflows/ci.yml`) runs lint, all three test suites, a shell syntax check and a ZIP build on Linux, and the tests plus a PowerShell 5.1 parse of every script on Windows. Things CI can't check: a real U1, BambuStudio's built-in browser, the Windows installer GUI and UAC. Say so in the pull request when a change touches them.

## Releasing

1. Update the version in `bridge-node/package.json` (all Windows and Linux installers read it from there automatically).
2. Move the changes under a new heading in `CHANGELOG.md`.
3. Merge to `main`, then on GitHub: **Releases → Draft a new release**, tag `v<version>` on `main`, paste the changelog entry, **Publish**.
4. The release workflow runs the tests, bundles `server.js` and `setup-wizard.js` with `esbuild` (`scripts/make-release.sh`; `scripts/make-zip.ps1` does the same on Windows) so installs/updates require no `npm install`, builds `u1-bridge-v<version>.zip` and attaches it.

Installed Bridges find the release through the ZIP's name, so the asset name must stay `u1-bridge-v<version>.zip`. A release without the ZIP (workflow still running) is ignored until it's attached.

## Self-update

`updater.js` lists releases and picks the newest published one with the ZIP, downloads it, checks size and GitHub's SHA-256 digest, unpacks it into `<settings>/update/<version>/` and checks `bridge-node/package.json`. It then starts `update-helper.ps1` (Windows: elevated and hidden, never prompts; closes BambuStudio with `CloseMainWindow()` like its X button, runs `files\scripts\install.ps1 -Unattended`, reopens BambuStudio through Explorer so it isn't elevated; CI runs it with `-NonInteractive` in `test/windows/`) or `update-helper.sh` (Linux: builds `<bridge>.new`, swaps, restarts, rolls back if the new version doesn't answer; under systemd it runs as its own `systemd-run --user` unit). Helpers report through `<settings>/update/status.json`. Details: traps.md #169, #172.
