#!/usr/bin/env bash
# Rebuilds the Material Symbols Outlined subset Mail uses (features/comms).
#
# The full Outlined face is ~3.9MB, and loading it with Mail held every API
# answer behind it on the same connection: Mail took ~12s to show anything
# (owner, 2026-12-10, "Mail is stuck"). Google Fonts cuts it to the names Mail
# uses (FILL 0..1 kept as an axis for the star, weight 400, size 24). Run this
# after adding an icon name in Mail, then commit the woff2 and the manifest.
set -euo pipefail
cd "$(dirname "$0")/.."
FONTS=src/assets/fonts
NAMES=$(node -e '
  const fs = require("fs");
  const all = new Set(fs.readFileSync("node_modules/material-symbols/index.d.ts","utf8").match(/"[a-z0-9_]+"/g).map((s) => s.slice(1, -1)));
  const n = new Set();
  for (const f of fs.readdirSync("src/features/comms")) {
    if (!/\.tsx?$/.test(f)) continue
    const s = fs.readFileSync("src/features/comms/" + f, "utf8");
    for (const m of s.matchAll(/\x27([a-z0-9_]+)\x27|"([a-z0-9_]+)"/g)) { const w = m[1] || m[2]; if (all.has(w) && w.length > 2) n.add(w) }
  }
  console.log([...n].sort().join(","));
')
URL="https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:opsz,wght,FILL,GRAD@24,400,0..1,0&icon_names=${NAMES}&display=block"
CSS=$(curl -fsS -A "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/124 Safari/537.36" "$URL")
SRC=$(printf '%s' "$CSS" | grep -o 'url([^)]*)' | head -1 | sed 's/^url(//;s/)$//')
[ -n "$SRC" ] || { echo "no woff2 in the Google Fonts response" >&2; exit 1; }
curl -fsS "$SRC" -o "$FONTS/material-symbols-outlined-mail.woff2"
node -e 'require("fs").writeFileSync(process.argv[2], JSON.stringify(process.argv[1].split(","), null, 2) + "\n")' "$NAMES" "$FONTS/material-symbols-outlined-mail.json"
ls -la "$FONTS/material-symbols-outlined-mail.woff2"
