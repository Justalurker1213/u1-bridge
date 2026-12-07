#!/bin/bash
# U1 Bridge - Linux reinstaller: runs install.sh, keeping your Bridge settings
# (printer connection, Spoolman, remote access) and skipping the setup questions.
exec bash "$(cd "$(dirname "$0")" && pwd)/install.sh" --reinstall "$@"
