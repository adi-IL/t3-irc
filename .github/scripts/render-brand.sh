#!/usr/bin/env bash
set -euo pipefail

out_dir="${1:?usage: render-brand.sh <output-dir>}"
mkdir -p "$out_dir"

command -v rsvg-convert >/dev/null 2>&1 || {
	echo "error: rsvg-convert is required (install librsvg2-bin)" >&2
	exit 1
}

rsvg-convert --version

# Preserves logo.svg aspect ratio (880x256 viewBox) at heights 256, 64, and 16.
renders=(
	"assets/icon.svg:256:256:icon-256.png"
	"assets/icon.svg:64:64:icon-64.png"
	"assets/icon.svg:16:16:icon-16.png"
	"assets/favicon.svg:256:256:favicon-256.png"
	"assets/favicon.svg:64:64:favicon-64.png"
	"assets/favicon.svg:16:16:favicon-16.png"
	"assets/logo.svg:880:256:logo-256.png"
	"assets/logo.svg:220:64:logo-64.png"
	"assets/logo.svg:55:16:logo-16.png"
)

for entry in "${renders[@]}"; do
	IFS=":" read -r src width height dest <<<"$entry"
	target="${out_dir}/${dest}"
	rsvg-convert -w "$width" -h "$height" "$src" -o "$target"
	python3 - "$target" "$width" "$height" <<'PY'
import pathlib, struct, sys

path = pathlib.Path(sys.argv[1])
expected_w = int(sys.argv[2])
expected_h = int(sys.argv[3])
data = path.read_bytes()
if len(data) < 24 or data[:8] != b"\x89PNG\r\n\x1a\n" or data[12:16] != b"IHDR":
    raise SystemExit(f"error: {path} is not a valid PNG")
width, height = struct.unpack(">II", data[16:24])
if (width, height) != (expected_w, expected_h):
    raise SystemExit(f"error: {path} has dimensions {width}x{height}, expected {expected_w}x{expected_h}")
print(f"rendered: {path.name} ({width}x{height}, {len(data)} bytes)")
PY
done
