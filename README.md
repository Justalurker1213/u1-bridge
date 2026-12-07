# U1 Bridge

Snapmaker U1 support for BambuStudio: printer, process and filament profiles, plus a small background service (the **Bridge**) that sends prints to the U1 and gives BambuStudio's **Device** tab a full control panel for it: camera, temperatures, fans, light, motion, filament mapping, Spoolman tracking, and more. Works on your home network, and away from home over Tailscale.

> Based on [VitasGuo/BambuStudio-SnapmakerU1-Compat](https://github.com/VitasGuo/BambuStudio-SnapmakerU1-Compat) (AGPL-3.0; its history is kept here), now developed separately: English-only, with Spoolman filament tracking, self-update and security hardening.
>
> This project is based on the plugin originally developed with Solo by ByteDance, in cooperation with Zhipu AI's GLM-5.1 & GLM-5.2 models.

> [!NOTE]
> **Built by Claude.** U1 Bridge's code, tests and documentation are written by [Claude](https://claude.ai), Anthropic's AI model, under the maintainer's direction. See [About this project](#about-this-project).

- [Install](#install) · [First print](#first-print) · [Updating](#updating) · [Printing away from home](#printing-away-from-home-tailscale) · [Spoolman](#spoolman-filament-tracking) · [Troubleshooting](#troubleshooting) · [Uninstall](#uninstall)
- [Changelog](CHANGELOG.md) · [Developer guide](docs/DEVELOPMENT.md) · [Pitfalls log](traps.md)

---

## Install

**You need:** Windows or Linux, [BambuStudio](https://bambulab.com/en/download/bambu-studio), and the U1 on the same network as your computer. The Bridge runs on [Node.js](https://nodejs.org) 18 or newer; the Windows installer downloads it for you if it's missing.

Download the latest **`u1-bridge-v….zip`** from the [Releases page](https://github.com/Justalurker1213/u1-bridge/releases/latest) and unzip it. **Close BambuStudio**, then:

### Windows

Double-click **`install.bat`** and approve the administrator prompt (the profiles go into BambuStudio's folder under Program Files). The setup window walks you through it:

1. **Welcome:** checks that BambuStudio is closed and whether Node.js is installed.
2. **Location:** the BambuStudio folder is found automatically (**Browse** if it's elsewhere). Choose whether the Bridge starts when you log in.
3. **Installing:** profiles and the Bridge are installed, with a live log.
4. **Connect your printer:** **Search** finds the U1 on your network, or type its IP, or connect through your home Bridge over Tailscale. **Test connection** checks it. An API key is only needed if your printer asks for one.
5. **Spoolman** (optional): enter your Spoolman address, **Connect**, and pick the spool on each toolhead.
6. **Almost done:** choose who can open the Bridge (this computer only, by default). **Finish** saves, restarts the Bridge and opens it in your browser.

Prefer a terminal? `install-console.bat` asks the same questions in a console window.

### Linux

```bash
chmod +x install.sh
./install.sh
```

The installer finds BambuStudio (.deb, folder install or AppImage), adds the profiles, installs the Bridge to `~/.local/share/BambuStudio-Bridge/bridge/`, asks the same setup questions in the terminal (press Enter to keep the value in brackets), and sets it up to start automatically (a systemd user service, or an autostart entry with a watchdog).

| BambuStudio install | Profiles go to | Notes |
|---|---|---|
| .deb package | `/opt/BambuStudio/resources/profiles/` | Permanent |
| Folder install | `<folder>/resources/profiles/` | Permanent |
| AppImage | `~/.config/BambuStudio/system/` | May be reset when BambuStudio restarts. For a permanent install, extract the AppImage (`--appimage-extract`) and point the installer at `squashfs-root/` |

### Changing settings later

Run `configure.bat` (Windows) or `./configure.sh` (Linux) for all settings, or e.g. `configure.bat printer` / `spoolman` / `remote` for one section. The connection can also be changed from the gear icon at the top of the Device tab.

Where things live:

| | Windows | Linux |
|---|---|---|
| Bridge | `<BambuStudio folder>\bridge\` | `~/.local/share/BambuStudio-Bridge/bridge/` |
| Settings and `bridge.log` | `%APPDATA%\BambuStudio-Bridge\` | `~/.config/BambuStudio-Bridge/` |

After installing you can delete the unzipped folder (keep `configure.bat`, `configure.ps1` and `install-common.psm1` if you want to re-run setup from there).

---

## First print

1. **Restart BambuStudio** completely, then **Add Printer → Snapmaker → Snapmaker U1** and pick the nozzle.
2. Choose filament presets that match what's loaded on the U1's toolheads (or use **Filament → Sync to slicer**, see [below](#sync-loaded-filaments-to-bambustudio)).
3. Slice, click **Print**, and choose **Print**.
4. The **Confirm Print** dialog opens in the **Device** tab:
   - the file, estimated time and weight;
   - **Filament mapping:** each filament the file actually prints with, and the toolhead it goes to. It's matched automatically by type and closest color; click a row to change it. Several filaments can share one toolhead;
   - **Build plate**, print options (bed leveling, flow calibration, timelapse) and, with Spoolman, **Use Spoolman temperatures**.
5. **Start Print.** Each step shows as it happens (G-code, filament, options, start). If the printer rejects the filament mapping, the print doesn't start and you see why.

Choosing **Upload** in BambuStudio only sends the file; start it later from the Device tab's file list.

### What's in the Device tab

| | |
|---|---|
| Camera | Live snapshots from the U1's camera |
| Control | Nozzle and bed temperatures, part and cavity fans, light, print speed, X/Y/Z moves and homing, pick up / park a toolhead, extrude / retract |
| Print job | Progress, layers, time, pause / resume / cancel, print history (click to reprint), printer error banner |
| Filament | What's loaded on each toolhead (click to edit type, brand and color for spools without RFID), **Sync to slicer** |
| Console | Fluidd, for everything else Klipper can do |
| Debug | The Bridge's recent log, with export |
| Convert | Make a BambuStudio file startable from the U1's touchscreen (see [Troubleshooting](#troubleshooting)) |
| Spools | [Spoolman](#spoolman-filament-tracking) settings and the spool on each toolhead |
| About | Version, [updates](#updating), tips |

### Build plates

BambuStudio only lets you choose the plate type for Bambu Lab printers; for others it always slices for Textured PEI. Confirm Print adds a **Build plate** choice with every plate your filaments support and the bed temperature for each. Pick another one and the Bridge rewrites the bed temperatures from the filament profile, adds the Z offset the U1 uses for the smooth (High Temp) PEI plate, and re-uploads the file before printing. Your last choice becomes the default.

### Sync loaded filaments to BambuStudio

**Filament → Sync to slicer** reads what's loaded on each toolhead (type, brand, color), picks the matching "@U1" filament preset and saves them as BambuStudio's filaments 1–4. BambuStudio only reads its filament list at startup, so if it's open the change is saved when you close it; reopen it and filaments 1–4 match toolheads 1–4. Projects opened from a .3mf keep their own filaments. Your previous settings are kept in `BambuStudio.conf.bridge-backup`.

---

## Updating

The Bridge checks this project's releases shortly after it starts and every 6 hours. When there's a newer version, an orange **Update** pill appears next to the version and a dot on **About**. Open **About → Updates** to read the release notes and press **Update now** (or **Check for updates** to look again).

The Bridge downloads the release, checks it against GitHub's checksum, and then:

- **Windows:** approve the Windows permission prompt with your own account. A small window waits for you to **close BambuStudio**, installs the update (your settings and auto-start choice are kept), and offers to reopen BambuStudio. To cancel, close that window before closing BambuStudio.
- **Linux:** the new Bridge is prepared next to the current one and the Bridge restarts on it; the page reloads when it's back. If the new version doesn't start, the previous one is put back. Printer profiles aren't changed (they may need `sudo`): if the release notes mention profile changes, also run `./reinstall.sh` from the release ZIP.

Updates can only be started on the computer the Bridge runs on. The result shows in About afterwards; details are in `update/update-install.log` in the settings folder.

You can always update by hand: download the ZIP and run **`reinstall.bat`** / **`./reinstall.sh`** (keeps your settings, no questions), or `install.bat` / `./install.sh` to go through setup again.

---

## Printing away from home (Tailscale)

Print to your U1 from anywhere, with no cloud service in between: your laptop's Bridge forwards to the Bridge at home over [Tailscale](https://tailscale.com) (WireGuard, encrypted end to end). Confirm Print opens on the laptop, exactly as at home; the home computer just relays.

```
Laptop: BambuStudio → Bridge ──Tailscale──→ home Bridge → U1
```

1. Install Tailscale on the home computer and the laptop, signed in to the same account (the free plan is enough), with HTTPS enabled for your tailnet.
2. On the **home** computer, run once (no administrator needed; it survives restarts):
   `tailscale serve --bg http://127.0.0.1:13628`
3. Install U1 Bridge on the **laptop**. In the installer's **Connect your printer** step, or later via the Device tab's gear icon → **Remote Bridge**, enter the home address shown by Tailscale (e.g. `https://home-pc.tailxxxx.ts.net`) and **Test** it.
4. Slice and print as usual.

Large files upload at your home connection's upload speed (at 5 Mbps, 100 MB takes about 3 minutes). If the laptop's Bridge can't reach home, you can still open `https://<home-pc>.ts.net/fluidd` in a browser.

**Alternative without `tailscale serve`:** the gear icon → **Remote access** can make the home Bridge listen on its Tailscale address (**Tailnet only**) or on all networks (not recommended). Windows Firewall then has to allow Node.js; if you once clicked **Cancel** on its prompt, a blocking rule was saved that an administrator has to delete. `tailscale serve` avoids all of that.

With remote access on, other devices can print and use the Device tab, but connection settings, remote access, restarting the Bridge and updates only work on the home computer itself.

---

## Spoolman filament tracking

The U1's stock firmware can't run Moonraker's own Spoolman support, so the Bridge does the bookkeeping:

1. Device tab → **Spools**: enter your Spoolman address (e.g. `http://192.168.1.50:7912`), **Test**, tick **Record filament usage** and **Save**.
2. Each toolhead's spool is picked from what the printer reports as loaded (same material, closest color) and follows filament swaps. Pick a spool by hand to override, or **Match from printer** to re-match all four.
3. Print as usual. When a print ends, the filament each toolhead used is recorded against its spool.

- Usage comes from the G-code itself (extrusion per tool), using the filament mapping you confirmed. Cancelled or failed prints are prorated by how much was actually extruded.
- Prints started from the printer's screen or the Snapmaker app are tracked too (option **Also track prints started from the printer screen or Snapmaker app**), assuming no remapping.
- If Spoolman can't be reached, reports are queued and retried. If your printer's Moonraker has its own Spoolman support (custom firmware), the Bridge doesn't report, so nothing is counted twice.
- Away from home: enable Spoolman on **one** Bridge only, normally the laptop's (where you confirm prints), and make sure it can reach Spoolman.

**Use Spoolman temperatures** (in Confirm Print, on by default): each mapped spool's **Extruder temp** and **Bed temp** from Spoolman replace the slicer's, keeping the slicer's first-layer offset (preset 220 / first layer 225 with a 210 °C spool → 210 / 215). Spools without temperatures keep the slicer's values. If Spoolman can't be reached the print doesn't start; untick the option to use the slicer's temperatures.

---

## Troubleshooting

**The Snapmaker U1 doesn't appear in BambuStudio.** Close BambuStudio completely (check it isn't still running) and reopen it. If it still isn't there, run the installer again.

**I only see 2 filaments, or the U1 profiles vanished after a BambuStudio update.** Run `reinstall.bat` / `./reinstall.sh`; it restores the profiles and clears BambuStudio's filament cache. Your own presets are kept.

**Clicking Print starts printing without Confirm Print, or nothing happens.** Check that the Bridge is running: open `http://127.0.0.1:13628` in a browser. Check that the printer's **print host** in BambuStudio is `http://127.0.0.1:13628` (the installer sets it). Look at `bridge.log` in the settings folder, or the **Debug** tab.

**The printer isn't found.** The Bridge looks for it on your network when it starts. If that fails, use the gear icon at the top of the Device tab to enter its IP address.

**"Unrecognized gcode type" on the U1's touchscreen.** The U1's screen only starts files in OrcaSlicer's format. Printing from BambuStudio is unaffected. To start a BambuStudio file from the screen, convert it first in the Device tab's **Convert** tab.

**Something else.** [Open an issue](https://github.com/Justalurker1213/u1-bridge/issues) with what you did, what happened, and the Debug tab's **Export** (it leaves out your API key).

---

## Uninstall

**Windows:** right-click `uninstall.bat` → **Run as administrator**.
**Linux:** `./uninstall.sh`

Both stop the Bridge, remove auto-start, the profiles and the Bridge's settings, and keep your own filament presets.

---

## Security

The Bridge accepts commands without a password, because BambuStudio's built-in browser can't send one. To keep it safe:

- It listens only on this computer unless you turn on remote access, and then only for your tailnet (or your network, if you choose that).
- Requests from other websites are blocked, including through DNS tricks. If you reach the Bridge through a name of your own (e.g. a reverse proxy), add it to `"allowedHosts"` in `bridge_config.json`.
- Settings changes, restarts, opening links on this computer and updates only work on this computer.
- Your printer's API key stays in `bridge_config.json` (readable only by you on Linux) and is left out of debug exports. Values sent to the printer as G-code are validated.
- Updates are checked against GitHub's checksum before they're installed. The Windows installer only runs a Node.js installer that is signed by the OpenJS Foundation.

Found a security problem? Please [open an issue](https://github.com/Justalurker1213/u1-bridge/issues) without details and ask for a private contact.

---

## About this project

U1 Bridge is built by Claude, Anthropic's AI model: the code, tests and documentation since the fork were written by Claude, with the maintainer choosing what to build, reviewing the changes and testing them on a real Snapmaker U1. The original project it's based on was itself AI-assisted (see the top of this page).

Every change goes through automated tests before it's merged, but not everything can be tested automatically (a real printer, BambuStudio's built-in browser, the Windows installer). As with any open-source software, it comes with no warranty: keep an eye on your first prints after an update, and please [report problems](https://github.com/Justalurker1213/u1-bridge/issues).

---

## License

[GNU Affero General Public License v3.0](LICENSE).

Profiles and code from: [BambuStudio-SnapmakerU1-Compat](https://github.com/VitasGuo/BambuStudio-SnapmakerU1-Compat) (AGPL-3.0), [OrcaSlicer](https://github.com/SoftFever/OrcaSlicer) (AGPL-3.0), [BambuStudio](https://github.com/bambulab/BambuStudio) (AGPL-3.0). Printer communication uses [Moonraker](https://github.com/Arksine/moonraker) (GPL-3.0) and [Klipper](https://github.com/Klipper3d/klipper) (GPL-3.0).
