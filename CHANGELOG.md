# Changelog

U1 Bridge versions started at 1.0.0 when the project moved to its own repository. Entries before that (5.x and earlier) are from the original project by VitasGuo and the fork it grew out of. Pitfall numbers (#…) refer to [traps.md](traps.md).

## Unreleased

**Added**
- **Assistant page in the Device tab.** It reads the plate you have open in BambuStudio, saved or not, and can:
  - check a model for overhangs, thin walls, parts that start in mid-air and a weak grip on the bed, with suggested settings for a clean, strong or fast print;
  - compare the four best ways to lay a model down, with pictures;
  - slice the versions with your own BambuStudio and compare time, filament and support;
  - open the version you picked as a new project in a second BambuStudio window. Your open project isn't changed;
  - make a filament profile from an existing one.

  It works offline, needs BambuStudio's Auto-Backup (on by default), and only answers on the computer the Bridge runs on (#175).

## 1.5.0

**Added**
- **Light/dark toggle in the top bar**, next to the Wi-Fi icon. Your choice is saved and applies to the Device tab, Convert tab and Spools page. Picking the same theme BambuStudio uses goes back to following BambuStudio's Dark Mode.

**Fixed**
- **The first print no longer freezes BambuStudio 02.09.02 on Windows.** You no longer need to press Ctrl+J yourself: the Bridge opens BambuStudio's upload queue window once per launch and closes it right away, so you may see it flash. It waits until BambuStudio is in front and you're not typing or clicking. To turn it off, set `"uploadQueueFix": false` in `bridge_config.json` and restart the Bridge (#174).

## 1.4.0

**Changed**
- **Use Spoolman temperatures sets only the nozzle.** The bed temperature now always follows the build plate picked in Confirm Print (the slicer's filament setting for that plate) instead of the spool's bed temp in Spoolman.

**Added**
- **Automatic dark mode following BambuStudio.** The Device tab, Convert tab, and Spools page now read `app.dark_color_mode` from `BambuStudio.conf` and match BambuStudio's dark theme automatically (with zero white flash on load and live sync when returning to the tab).

## 1.3.0

**Added**
- **Multi-printer support.** Save multiple printers in the gear settings dialog (each with its own name, host/port, and optional API key) and switch between them from the top bar or settings modal.

**Changed**
- **Self-contained release bundles (zero `npm install` on install/update).** Release ZIPs now ship pre-bundled `server.js` and `setup-wizard.js` built with `esbuild`, so Windows and Linux installs and self-updates finish in seconds and work offline.
- **Persistent Moonraker WebSocket for JSON-RPC.** Reuses one auto-reconnecting WebSocket connection instead of opening a fresh socket on every printer command.
- **Built-in Node.js `fetch` & `FormData`.** Dropped the unmaintained `node-fetch` v2 and `form-data` dependencies.
- **Single source of truth for version numbers.** Windows and Linux installers now read the version directly from `bridge-node/package.json`.

**Fixed**
- **Windows updater tray/background hint.** When BambuStudio is running with no open window (minimized to system tray or lingering in the background), `update-helper.ps1` now fails fast with a clear prompt instead of waiting 5 minutes.
- **Graceful shutdown and clean crash recovery.** Added `SIGINT`/`SIGTERM` cleanup and exited cleanly on `uncaughtException` so Windows watchdog / Linux systemd restarts the Bridge in a clean state.

## 1.2.0

**Changed**
- **Windows updates run by themselves.** After you confirm and approve the Windows permission prompt, BambuStudio closes, the update installs in the background and BambuStudio reopens. No window to watch or questions to answer. If your project has unsaved changes, BambuStudio asks before closing (#172).
- Cleaned up the release ZIP and repo root: only `install.bat`, `uninstall.bat`, `install.sh`, `uninstall.sh`, `README.md`, `LICENSE`, `bridge-node/`, and `files/` sit at the top level (profiles, WebUI assets, PowerShell modules, and secondary scripts live under `files/`; developer logs `CHANGELOG.md`/`traps.md` are omitted from the release ZIP).
- Removed Tailscale / Remote Bridge cascade and remote-access bind modes; the Bridge now always binds to `127.0.0.1` only.
- About and the README now say that U1 Bridge is built by Claude, Anthropic's AI model, under the maintainer's direction.

**Fixed & Hardened**
- **Camera live view works again.** Since 5.53.0 the printer rejected the Bridge's "start camera" request, so the view showed one frozen picture (#173).
- Security: tightened cross-origin checks (blocks `same-site` / other-port `localhost` origins and `Forwarded`/`X-Real-IP` proxy headers), added `requireLocal()` and URL validation to Spoolman and filament-sync routes, fixed inline `onclick` escaping in Updates, eliminated G-code interpolation in `doPrintSimple`, fixed unescaped paths in Linux installer `node -e` calls, added ZIP size bounds and mandatory SHA-256 verification in the updater, and stopped launching the Bridge/browser elevated on Windows after install/update.
- Printer connection: clearing a saved API key now works from the Device tab settings modal, switching printer hosts clears the previous printer's API key, and Moonraker WebSocket connections now pass `X-API-Key`.
- WebSocket & proxy: prevented `RangeError` on non-sendable WebSocket close codes (`1005`/`1006`/`1015`), fixed client Set leaks, fixed multipart body streaming and header stripping in the Moonraker proxy, and routed camera dynamic URLs through the Bridge.
- Confirm Print & Device tab: prevented starting an unrelated pending upload when printing from Files/History, preserved `printPlan` types when changing filament dropdowns, guarded `move()`/`homeAll()` while printing, separated fan slider debounce timers, and rejected malformed filament maps instead of starting unmapped prints.
- Spoolman & G-code Convert: fixed missed filament swaps after transient Spoolman outages, invalidated spool cache on URL change, guarded filament-sync `_watch()` against cancellation/overlap races, and fixed `gcode_convert.js` numeric tool sorting and directory rescanning.
- Installers & updaters: fixed Windows `bambu-studio` process detection in `install-common.psm1` and `update-helper.ps1`, preserved BambuStudio's `# MD5 checksum` when cleaning `BambuStudio.conf`, scoped uninstaller process termination to the Bridge only, fixed Linux systemd detection (`systemctl --user list-units`), case-insensitive cron cleanup, `sudo` profile removal, and non-systemd update rollback PID handling.

## 1.1.0

**Fixed**
- The Device tab now gets live updates from the printer. The Bridge forwarded the printer's messages to the browser as binary data the page couldn't read, so status only refreshed through the tab's 2-second polling; Fluidd (Console tab) uses the same connection (#171).
- Linux installer: the "BambuStudio is running" check no longer matches unrelated programs whose command line contains "bambu" (for example the installer itself, unzipped into a folder with that name).

**Changed**
- Prints are confirmed in the Device tab's **Confirm Print** dialog only. The separate pop-up window (PowerShell on Windows, zenity on Linux) is gone: an upload from BambuStudio now waits in the Device tab, the same way remote prints already did.
- Reinstalling keeps your settings without asking the setup questions again: `reinstall.bat` / `./reinstall.sh` run the installer with `-Reinstall` / `--reinstall`.

**For developers**
- `server.js` split into `lib/` and `routes/`; `webui.html` split into `css/` and `js/`; no endpoint or behavior changes beyond the above.
- CI on every pull request: lint, unit tests, end-to-end tests against a fake printer, Device tab tests in Chrome, PowerShell 5.1 syntax check, release ZIP build.
- New [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## 1.0.0 (2026-12-06)

First release as **U1 Bridge**.

- **Check for updates / Update now** in About: the Bridge finds new releases, downloads and verifies the ZIP, and installs it (Windows: after you close BambuStudio; Linux: in place, with rollback) (#169).
- Fixes: the Linux launcher no longer treats `NODE_PATH` (Node's module-folder variable) as the node program, which stopped the Bridge from starting where it's set; console installs no longer crash at "Press Enter to exit".
- Security fixes from a review (#170): the printer API key could be sent to another host through the WebUI proxy or a remote settings change; settings, restart and opening links are now limited to this computer; JSONP callbacks, printer addresses and G-code colors are validated.
- UI: Debug tab layout, speed buttons overlapping the toolhead panel, clearer printer status wording.

## Earlier versions (original project and fork)

- **v5.53.0** (2026-12-06) - Filament mapping fixes: the Confirm Print dialog lists only the filaments the G-code really prints with (from the Bridge's own scan, not Moonraker's metadata, which can still be unparsed right after an upload), keeps your toolhead picks if it redraws, and the Bridge now waits for the printer's real reply and reads the map back before starting, so a rejected or ignored map stops the print with an error instead of printing on the wrong toolhead (traps.md #168). New: **Use Spoolman temperatures** prints with the nozzle/bed temperatures of the mapped spools
- **v5.52.1** (2026-12-03) - Faster Start Print: filament mapping is sent to the printer in one command batch instead of one connection per toolhead (traps.md #167)
- **v5.52.0** (2026-12-03) - Start Print progress in the Confirm Print dialog: instead of "Calibrating...", it shows each step (build plate re-target with download/upload MB, filament mapping, print options, starting) with a progress bar and step strip; errors appear inline (traps.md #166)
- **v5.51.0** (2026-12-03) - "Sending to Printer" dialog on the Device tab: after clicking Print it shows upload progress (receiving → preparing → uploading with % and MB → loading print details) until the Confirm Print dialog opens; upload failures show the error instead of silently doing nothing (traps.md #165)
- **v5.50.0** (2026-12-02) - Build plate choice in the print dialog (BambuStudio locks third-party printers to Textured PEI; the Bridge re-targets bed temperatures and the smooth-plate Z offset); **Sync to slicer** puts the filaments loaded on the U1 into BambuStudio's filament list; Spoolman spools follow what the printer reports as loaded; Spools opens inside the Bridge window with the sidebar
- **v5.49.1** (2026-12-02) - Windows installer window no longer disappears right after the administrator prompt (it was being started hidden); installer errors are now shown and logged to `%TEMP%\snapmaker-u1-installer.log`; downloaded files are unblocked automatically; release workflow fixed
- **v5.49.0** (2026-12-02, first release of this fork) - Graphical Windows installer (`install.bat`; text mode in `install-console.bat`); guided setup in the installers (printer search/test, Spoolman with spool picker, access, auto-start) + `configure.bat`/`configure.sh`; installer stops the old Bridge and watchdog before replacing files and reports npm failures; watchdog fixed (it failed to parse on Windows PowerShell 5.1 and assumed C:\\Program Files); English-only (Chinese docs and UI removed); AI Lab removed (G-code conversion kept as `gcode_convert.js`; old AI settings and API key are dropped from the config on next save); Spoolman filament tracking (`/spoolman`); security hardening (cross-site + DNS-rebinding guards, path-traversal fix in G-code file endpoints, G-code injection validation, zenity without a shell, API key redacted from debug export); log rotation at 10 MB; no self-respawn under systemd; install.sh detects npm failures
- **v5.48.0** (2026-10-08) - Fixed 8+ color project filament mapping showing only the first 4 slots (traps.md #164): the G-code slots in the webui.html print-confirm dialog are now dynamic — rendered according to the actual slot count in the metadata (supports 8+ color BambuStudio projects); mapping rows show only the colors **actually used** by the gcode (`filament_used_mm>0` filter, falling back to showing all typed slots when no usage data exists); physical slots remain 4 (U1 is a four-head machine); also fixed two issues — auto-match grabbing physical slots for unused slots, and `SET_PRINT_USED_EXTRUDERS` mislabeling unused physical heads; version numbers fully unified (fixed version numbers missed in webui.html/install scripts in v5.47.0)
- **v5.47.0** (2026-08-24) - Cascade link network efficiency optimization + large-file transfer stability (targeted fix for "lag" observed on external networks): 1) **keep-alive connection pool** (http/https Agent) — previously each request created a new TCP+TLS connection, and each TLS handshake across Tailscale cost +100~400ms; tens of requests per panel refresh was the main cause of "lag"; 2) **gzip response compression** (express compression, ≥1KB, JSONP `cb=` requests exempted to protect old WebViews) — cross-network traffic for file lists/G-code text reduced ~70-80%; 3) **streaming relay** (proxyToMoonraker/webcam switched from arrayBuffer full buffering to pipeline) — a 146MB G-code cascade download verified complete (17.5s) with zero full-memory buffering on either end; 4) **WS 30s ping keep-alive** — prevents panel state freezing from idle disconnects through Tailscale/NAT; 5) **automatic retry of transient upload network errors** (ECONNRESET/ETIMEDOUT, etc., retrying once after 2s; Moonraker uploads are idempotent and safe); 6) deploy-home.ps1 added dependency auto-sync (compression is a new runtime dependency; a missing old node_modules would crash on startup)
- **v5.46.0** (2026-08-24) - Cascade architecture (two Bridges) + WebUI graphical connection configuration: remote Bridge A treats home Bridge B as a "printer" — popups/slicing/AI Lab all handled locally on A, with B doing pure relay, printer credentials stored only on B's side; WebUI gear settings added the Connection section (Local printer / Remote Bridge radio buttons + Test connectivity detection via `/api/bridge/test_upstream.js`); the installer returned to pure-local (removed v5.45.0's command-line mode selection; all remote configuration moved to the WebUI); fixed the always-reproducible gzip forwarding header bug in the cascade (node-fetch forwards the original content-encoding header after auto-decompression, causing the downstream gunzip of plain text to report "incorrect header check", traps.md #161); added the `BRIDGE_CONFIG_DIR` environment variable for multi-instance debugging (traps.md #162); test script restored net_utils.test.js back to 52/52 (traps.md #163)
- **v5.45.0** (2026-08-24) - Installer remote mode works out of the box (replaced by WebUI configuration in v5.46.0): choose local/remote mode at install time; remote mode auto-detects a Bridge on an online tailnet device and rewrites print_host; supports BambuStudio stable/Beta dual-channel config directories (traps.md #159); fixed the machine JSON regex matching (traps.md #158); Linux scripts CRLF newline fix + `.gitattributes` regression guard (traps.md #160); added deploy-home.ps1 (one-click home machine deployment) + make-zip.ps1 (release packaging)
- **v5.44.1** (2026-08-24) - Tailscale Serve remote printing adaptation: during deployment it was discovered that Windows Firewall has a node.exe inbound Block rule (auto-generated when "Cancel" was clicked in a firewall popup, with higher priority than Allow, traps.md #154), making the direct-connection mode unreachable from the internet without admin rights to delete it. Switched to `tailscale serve` (tailscaled proxies on loopback + auto HTTPS certificate, zero firewall configuration): 1) `netUtils.js` added `isLocalRequest(req)` — only loopback without `X-Forwarded-For` is judged local; loopback + XFF = remote request proxied through serve (traps.md #155), fixing the issue where remote uploads wrongly popped the home desktop dialog in serve scenarios; 2) README remote printing section rewritten: serve is the recommended path, bind direct connection downgraded to advanced mode; 3) unit tests added 8 isLocalRequest cases (52 total)
- **v5.44.0** (2026-08-24) - Tailscale remote printing official release: 1) **confirm interaction follows the request initiator** — local requests pop the local desktop dialog (unchanged); remote requests skip the home desktop popup and return upload success immediately, with the confirm dialog appearing in the remote WebUI (Device tab), the home computer acting as a pure data bridge; 2) **dual-channel race fix** — `dialog.js` added `cancelActiveDialog()`, which automatically closes leftover desktop dialogs after WebUI confirm/cancel, eliminating duplicate-print risk; 3) **three-state bind** (`127.0.0.1`/`tailnet`/`0.0.0.0`) — the recommended tailnet mode dual-listens the tailnet IP + loopback, unreachable from the LAN with zero changes to local BambuStudio; 4) **Tailscale status detection** — `tailscale status --json` retrieves the MagicDNS hostname + online status (NIC scan fallback, 10s cache); the WebUI settings popup shows the recommended Remote URL for one-click copy; 5) added `netUtils.js` (isLocalAddress pure function) + 16 unit tests (44 total)
- **v5.38.0** (2026-07-02) - AI Lab/G-code conversion bilingualization + print dialog format indicator (traps.md #149, #150): 1) `ailab.js` / `gcvt.js` added the `aiT(zh,en)` / `gcvtT(zh,en)` translation functions; the IIFE was changed to a re-callable function + ApplyLang function, with `setLang()` calling re-render at the end; ~90 text points fully bilingualized, following the WebUI language switch; 2) `server.js` added the `check_gcode_format.js` JSONP endpoint (HTTP Range download of the first 32KB for format detection); `showPrintDialog` asynchronously displays the format indicator, showing an orange warning + "Go to Convert" jump link for BambuStudio format
- **v5.37.3** (2026-06-29) - Fixed upload timeout regression bug (traps.md #148): the v5.37.2 code-review fix M2 added fixed timeouts to upload/download (120s/60s), causing large G-code files to time out and be aborted on slow networks with `HTTP 500: The user aborted a request`. Uploads and downloads reverted to bare `fetch` (no timeout); list operations keep the 10s timeout
- **v5.37.2** (2026-06-29) - Full code-review security fixes (traps.md #142-#147): setup page mDNS XSS (H1, added escHtml escaping); dialog.js fetch timeout normalization missed (M1, AbortController); three AI Lab endpoints in server.js used bare fetch without timeouts (M2, fetchWithTimeout); webui.html file list double-escaping failure XSS (M3, data-path + dataset); ailab.js/gcvt.js escape functions missing single quotes (M4, added &#39;); extruder_map_table GET query had no size limit (M5, 4096 bytes + Array validation); printer settings popup curHost/curPort not escaped (L1)
- **v5.37.1** (2026-06-29) - Fixed G-code conversion EXECUTABLE_BLOCK range error (traps.md #141): `EXECUTABLE_BLOCK_END` moved from the startup code to after `PRINT_END`, wrapping the entire print process, consistent with OrcaSlicer's native format; added unit tests to verify
- **v5.37.0** (2026-06-29) - Phase 4 unit tests + fetch timeout normalization + code organization: 1) created the `test/` directory + `node:test` framework; 28 tests covering 5 patchGcodeContent operations + convertGcodeContent format detection/conversion; extracted the pure functions `patchGcodeContent`/`convertGcodeContent` (no file I/O) for testability; 2) added the `fetchWithTimeout` helper using the standard AbortController to replace node-fetch v2's non-standard `timeout` option; all 8 fetch call sites replaced; 3) extracted patchGcodeLayout from handleUploadWithConfirm into a top-level function
- **v5.36.1** (2026-06-29) - Fixed AI Q&A streaming empty response (traps.md #138): backend `printQAStream` streaming read changed from `resp.body.getReader()` to `for await` async iterator (node-fetch v2 compatible); frontend done branch checks `pd.error` to display the error message instead of "empty response"; qa_stream_start removed the redundant query parameter
- **v5.36.0** (2026-06-29) - Phase 3 shared AI invocation module extraction + PowerShell script refactor: 1) extracted `bridge-node/aiClient.js` (AiClient class + AI_PROVIDERS + extractErrorMessage); the three slice_agent.js functions (testAiConnection/optimizeGcode/printQAStream) refactored, eliminating ~50 lines of duplication + unified error handling (fixed lost cause chains); 2) ailab.js optimize_gcode removed 4 redundant query parameters, eliminating the apiKey GET URL leak risk; 3) extracted the `install-common.psm1` module (14 shared functions, 558 lines): install.ps1 508→199 / reinstall.ps1 524→228 / uninstall.ps1 236→157; parameterized design; `exit 1` → `throw` + caller-side try/catch; unified regex fallback enablement
- **v5.35.0** (2026-06-29) - Phase 2 dead code cleanup + frontend XSS fixes: deleted 22 dead functions from slice_agent.js (-1448 lines/-47.2%) + 10 dead endpoints from server.js; fixed 10 XSS issues (ailab.js code block reverse decoding / webui.html filename and filament type not escaped / gcvt.js error message temperature values not escaped)
- **v5.34.0** (2026-06-29) - Phase 1 security hardening + resource leak fixes (11 items): JSONP cb injection / open_external command injection / upload temp file leak / listGcodeFiles full read / add_retract timing / extractGcodeStats G92 E0 miscount / printQAStream leak / loadJS DOM leak / ws.onmessage exception guard / dialog Linux crash / reinstall watchdog file lock
- **v5.33.0** (2026-06-27) - WebUI top bar added a printer settings popup (gear icon) to manually edit IP/Port/API Key
- **v5.32.1** (2026-06-27) - Fixed npm install failure on Node.js v26 (`Get-Command` returning `npm.ps1` caused a syntax error)
- **v5.32.0** (2026-06-27) - AI print assistant streaming output + Thinking mode support (auto-detects reasoning_content, collapses to show the thinking process)
- **v5.31.4** (2026-06-21) - Fixed local model API Key check wrongly blocking
- **v5.31.3** (2026-06-21) - Fixed connection failure after LMStudio model upgrade (auto model discovery)
- **v5.31.2** (2026-06-18) - Fixed start-hidden.vbs parentheses path syntax error (800A03EA)
- **v5.31.1** (2026-06-17) - Code review fixes: version number consistency + skills document naming unification
- **v5.31.0** (2026-06-15) - G-code conversion separated into its own sidebar tab (split from AI Lab)
- **v5.30.0** (2026-06-10) - Bridge watchdog (auto-restart on crash) + uncaughtException guard
- **v5.29.3** (2026-06-10) - G-code conversion EXEC block improvements (temperature/priming process/format detection fixes)
- **v5.29.0** (2026-06-10) - G-code conversion feature (BambuStudio→OrcaSlicer compatible) + upload field name fix
- **v5.28.3** (2026-06-10) - Fixed replace_speed speed unit conversion (mm/s→mm/min)
- **v5.28.2** (2026-06-10) - Fixed printer download + explorer error + log is not defined
- **v5.28.1** (2026-06-10) - Printer gcode download progress bar
- **v5.28.0** (2026-06-10) - G-code comparison preview LCS Diff algorithm + optimization report MD + patchGcode fix
- **v5.27.0** (2026-06-08) - AI Lab split into standalone files (ailab.css+ailab.js) + G-code Word-style comparison preview
- **v5.26.0** (2026-06-08) - Print assistant globalized + G-code comparison preview
- **v5.25.0** (2026-06-08) - AI Lab focused on G-code optimization (removed AI slicing/advanced slicing)
- **v5.24.0** (2026-06-08) - AI Lab feature completion (optimized upload, Q&A rendering enhancements)
- **v5.23.0** (2026-06-08) - AI Lab three feature directions (G-code optimization/print Q&A/advanced slicing)
- **v5.22.0** (2026-06-08) - G-code quality aligned with OrcaSlicer
- **v5.21.0** (2026-06-08) - Workspace Markdown system
- **v5.20.0** (2026-06-08) - AI Lab module
- **v5.19.0** (2026-06-03) - Fixed filament info being overwritten by gcode
- **v5.18.1** (2026-05-30) - Print layer progress + protect user-defined presets
- **v5.18.0** (2026-05-30) - CIEDE2000 color matching + OrcaSlicer reverse analysis
- **v5.16.1** (2026-05-27) - Fixed severe filament mapping not taking effect bug
- **v5.16.0** (2026-05-27) - External link jump fix
- **v5.15.0** (2026-05-27) - Filament color similarity matching + GitHub version update detection
- **v5.14.0** (2026-05-27) - Filament matching core type extraction + custom dropdown + About page
- **v5.13.0** (2026-05-27) - Filament mapping algorithm fix + dropdown selector
- **v5.12.1** (2026-05-27) - Print confirm dialog redesign (3 sections)
- **v5.12.0** (2026-05-27) - WebUI comprehensive optimization + filament matching
- **v5.11.0** (2026-05-27) - Control panel UI optimization + device status display
- **v5.10.1** (2026-05-27) - Fixed fan control parameter range
- **v5.10.0** (2026-05-27) - Aligned with OrcaSlicer native experience
- **v5.9.0** (2026-05-27) - Fixed camera parameters + temperature polling
- **v5.8.3** (2026-05-27) - Fixed bed leveling parameter names
- **v5.8.0** (2026-05-27) - Fixed JSON-RPC method names + camera server-side monitoring
- **v5.7.3** (2026-05-26) - Install script enhancements + WebUI offline detection
- **v5.7.0** (2026-05-25) - Chinese/English switching + flow calibration + Speed 5 levels
- **v5.5.0** (2026-05-25) - WebUI fully switched from fetch to JSONP
- **v5.0** (2026-05-24) - Node.js Bridge rewrite
- **v3.0** (2026-05-14) - Full-brand filament library
- **v1.0** (2026-05-13) - Initial version
