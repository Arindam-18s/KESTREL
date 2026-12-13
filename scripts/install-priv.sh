#!/usr/bin/env bash
# Installs KESTREL's privileged part. Run as your normal user; it asks for your
# sudo password once. Re-run after rebuilding build/kestrel or changing
# engines.js or src/main.c, because the root copies are not updated otherwise.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT_DIR="$(pwd)"
LIB=/usr/local/lib/kestrel
WHO="$(id -un)"

[ "$(id -u)" -ne 0 ] || { echo "run this as your normal user, not with sudo"; exit 1; }
[ -x build/kestrel ] || { echo "build the runtime first: gcc -Wall -Wextra -std=gnu11 src/main.c -o build/kestrel"; exit 1; }
mkdir -p containers logs

TMP=$(mktemp)
KESTREL_ROOT="$ROOT_DIR" node scripts/export-engines.mjs > "$TMP"

sudo install -d -o root -g root -m 755 "$LIB"
sudo install -o root -g root -m 755 build/kestrel "$LIB/kestrel-runtime"
sudo install -o root -g root -m 755 priv/kestrel-priv.py "$LIB/kestrel-priv"
sudo install -o root -g root -m 644 "$TMP" "$LIB/config.json"
rm -f "$TMP"

echo "$WHO ALL=(root) NOPASSWD: $LIB/kestrel-priv" | sudo tee /etc/sudoers.d/kestrel > /dev/null
sudo chmod 440 /etc/sudoers.d/kestrel
if ! sudo visudo -cf /etc/sudoers.d/kestrel > /dev/null; then
  sudo rm -f /etc/sudoers.d/kestrel
  echo "the sudoers rule was invalid and has been removed"
  exit 1
fi

echo "installed:"
echo "  $LIB/kestrel-runtime   root-owned runtime"
echo "  $LIB/kestrel-priv      root-owned helper; the only thing $WHO may run as root"
echo "  /etc/sudoers.d/kestrel"
