#!/bin/bash
# U1 Bridge - Linux reinstaller: runs install.sh, keeping your Bridge settings
# (printer connection, Spoolman) and skipping the setup questions.
PKG_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
exec bash "$PKG_DIR/install.sh" --reinstall "$@"
