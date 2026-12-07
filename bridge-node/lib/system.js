"use strict";
/** Open a URL or folder with the operating system. */
const { spawn } = require("child_process");

// Open a path (URL or directory) using the OS default handler — spawn-based, no shell, no injection
function openPathExternally(target) {
  return new Promise((resolve) => {
    let cmd, args;
    if (process.platform === "win32") {
      // explorer.exe handles both URLs (default browser) and directories
      cmd = "explorer";
      args = [target];
    } else if (process.platform === "darwin") {
      cmd = "open";
      args = [target];
    } else {
      cmd = "xdg-open";
      args = [target];
    }
    const child = spawn(cmd, args, { windowsHide: false });
    let settled = false;
    const done = (err) => {
      if (settled) return;
      settled = true;
      resolve(err);
    };
    child.on("error", done);
    child.on("exit", (code) => {
      // Windows explorer returns non-zero even on success — treat as success on Windows
      if (code !== 0 && process.platform !== "win32") {
        done(new Error(`${cmd} exited with code ${code}`));
      } else {
        done(null);
      }
    });
    // Safety timeout in case neither event fires (explorer may detach)
    setTimeout(() => done(null), 2000);
  });
}

module.exports = { openPathExternally };
