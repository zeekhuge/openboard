#!/usr/bin/env bash
#
# Regenerate the PNG app icons from their SVG sources.
#
# The PNGs are committed so that a plain `npm run build` needs no image
# tooling; this script only has to run when the icon artwork changes.
#
# Requires: inkscape (https://inkscape.org) on PATH.
#
# Usage: bash scripts/generate-icons.sh
#
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ICON_DIR="${SCRIPT_DIR}/../public/icons"

if ! command -v inkscape >/dev/null 2>&1; then
  echo "error: inkscape not found on PATH" >&2
  exit 1
fi

render() {
  local src="$1" out="$2" size="$3"
  echo "  ${out}  (${size}x${size})"
  inkscape \
    --export-type=png \
    --export-filename="${out}" \
    --export-width="${size}" \
    --export-height="${size}" \
    "${src}" >/dev/null 2>&1
}

echo "Rendering app icons into ${ICON_DIR}"
render "${ICON_DIR}/icon.svg"          "${ICON_DIR}/icon-192.png"          192
render "${ICON_DIR}/icon.svg"          "${ICON_DIR}/icon-512.png"          512
render "${ICON_DIR}/icon-maskable.svg" "${ICON_DIR}/icon-192-maskable.png" 192
render "${ICON_DIR}/icon-maskable.svg" "${ICON_DIR}/icon-512-maskable.png" 512
render "${ICON_DIR}/icon-maskable.svg" "${ICON_DIR}/apple-touch-icon.png"   180

echo "Done."
