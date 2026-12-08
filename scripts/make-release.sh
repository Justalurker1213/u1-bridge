#!/bin/bash
# Build the release ZIP: dist/u1-bridge-v<version>.zip
# Bundles bridge-node with esbuild so users need zero `npm install`.
# Everything sits in one top-level folder so it unzips cleanly. Version comes
# from bridge-node/package.json. Needs: zip, node.
set -euo pipefail
cd "$(dirname "$0")/.."

VERSION=$(node -p "require('./bridge-node/package.json').version")
NAME="u1-bridge-v${VERSION}"
STAGE="$(mktemp -d)/$NAME"
OUT="dist/${NAME}.zip"

# Build self-contained bridge-node/dist (server.js, setup-wizard.js, helpers, package.json)
node bridge-node/build.js

ITEMS=(
  install.bat uninstall.bat
  install.sh uninstall.sh
  README.md LICENSE
  files
)

mkdir -p "$STAGE" dist
for item in "${ITEMS[@]}"; do
  [ -e "$item" ] || { echo "missing: $item" >&2; exit 1; }
  cp -R "$item" "$STAGE/"
done
cp -R bridge-node/dist "$STAGE/bridge-node"
rm -rf "$STAGE/files/web/dist"
chmod +x "$STAGE"/*.sh "$STAGE/files/scripts"/*.sh "$STAGE/bridge-node/start-bridge.sh" "$STAGE/bridge-node/update-helper.sh"

# Windows batch files must be CRLF (they may come from an LF checkout)
for f in "$STAGE"/*.bat "$STAGE/files/scripts"/*.bat; do
  sed -i 's/\r$//; s/$/\r/' "$f"
done

rm -f "$OUT"
(cd "$(dirname "$STAGE")" && zip -qr -X "$OLDPWD/$OUT" "$NAME")
rm -rf "$(dirname "$STAGE")"
echo "Built $OUT ($(du -h "$OUT" | cut -f1))"
