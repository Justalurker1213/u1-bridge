# U1 Bridge

Snapmaker U1 support for BambuStudio: profiles (`files/profiles/`), a Node.js Bridge (`bridge-node/`) that BambuStudio uploads prints to, and the Device tab WebUI (`files/web/`). Read `docs/DEVELOPMENT.md` for the architecture; `traps.md` explains past bugs (cite `#NNN` when one applies).

## Workflow
- Work on a branch and open a pull request to `main`; never push to a branch whose PR is already merged.
- Never merge pull requests or push to `main`: the maintainer merges. Say which merge method fits (squash for a single change; rebase for a series of distinct steps worth keeping apart).
- End every commit message with the maintainer as co-author (before Claude's own attribution lines):
  `Co-authored-by: Justalurker1213 <22498617+Justalurker1213@users.noreply.github.com>`
- Before pushing, in `bridge-node/`: `npm run lint && npm test && npm run test:e2e && npm run test:browser`. CI runs the same plus a Windows PowerShell 5.1 parse.
- For UI changes, check in Chrome against `node test/e2e/fake-moonraker.js` (see DEVELOPMENT.md) and look at the result.
- Say plainly what wasn't tested: a real U1, BambuStudio's built-in browser, the Windows installer and UAC.
- Add a `traps.md` entry for any non-obvious bug (Symptom / Root Cause / Solution) and a `CHANGELOG.md` line for anything a user would notice.

## Rules
- The Device tab can't use fetch/XHR: JSONP via `bridgeGET`/`bridgePOST`, server replies with `sendJsonp()`. Relative URLs only.
- Don't change endpoint paths or JSON shapes: the WebUI and installed updaters depend on them.
- Escape everything put into HTML (`escHtml` / `escapeHtml`, colors through `hex6`). Validate anything that becomes G-code (`security.js`).
- Settings changes and actions on the host computer go through `requireLocal()`.
- `printerConfig` is one shared object: change its properties, never reassign it.
- Device tab scripts are plain scripts sharing globals, loaded in order by `webui.html`; only `js/main.js` runs code at load.
- PowerShell must run on Windows PowerShell 5.1 (no `?.`, `??`, ternaries); `update-helper.ps1`, `queue-helper.ps1` and `watchdog.ps1` stay ASCII; `.bat` files are CRLF.
- English only, plain wording in the UI.
- The release asset must be named `u1-bridge-v<version>.zip` (the updater looks for it). Version lives in `bridge-node/package.json` plus installer banners (`git grep` the old version).
