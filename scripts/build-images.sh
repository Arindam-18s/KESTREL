#!/usr/bin/env bash
# Builds a trimmed root filesystem for each engine from its official image.
#   ./scripts/build-images.sh           reuse existing exports, trim again
#   ./scripts/build-images.sh --fresh   re-download and rebuild everything
set -euo pipefail
cd "$(dirname "$0")/.."

FRESH=0
[ "${1:-}" = "--fresh" ] && FRESH=1

ENGINE_IMAGES="mysql python node postgres"

declare -A SOURCE=(
  [mysql]=mysql:8.0
  [python]=python:3.12-alpine
  [node]=node:22-alpine
  [postgres]=postgres:16-alpine
)

for need in engines/mysql/kestrel-sandbox engines/postgres/kestrel-sandbox engines/postgres/kestrel-drop.c; do
  [ -f "$need" ] || { echo "missing $need"; exit 1; }
done

size() { sudo du -sh "$1" 2>/dev/null | cut -f1; }

prune() {
  local root=$1; shift
  for rel in "$@"; do sudo rm -rf "$root/$rel"; done
}

prune_names() {
  local root=$1; shift
  local expr=(-name "$1"); shift
  for pat in "$@"; do expr+=(-o -name "$pat"); done
  sudo find "$root" -depth \( "${expr[@]}" \) -exec sudo rm -rf {} + 2>/dev/null || true
}

trim_common() {
  prune "$1" usr/share/doc usr/share/man usr/share/info usr/share/locale \
    usr/share/i18n usr/lib/debug var/cache/apk var/cache/apt root/.cache
}

trim_mysql() {
  local r=$1
  trim_common "$r"
  prune "$r" usr/share/mysql-test usr/lib/mysql-test usr/include
  prune_names "$r/usr" 'mysql-test*' 'mysqltest*' 'mysqlsh*' 'mysqlrouter*'
}

trim_python() {
  local r=$1 py=usr/local/lib/python3.12
  trim_common "$r"
  prune "$r" usr/local/include usr/local/lib/pkgconfig usr/local/lib/libpython3.12.a \
    "$py/test" "$py/idlelib" "$py/tkinter" "$py/turtledemo" "$py/lib2to3" \
    "$py/ensurepip" "$py/pydoc_data" \
    "$py/site-packages/pip" "$py/site-packages/setuptools" \
    usr/local/bin/pip usr/local/bin/pip3 usr/local/bin/pip3.12 \
    usr/local/bin/idle3 usr/local/bin/idle3.12 usr/local/bin/pydoc3 usr/local/bin/pydoc3.12
  prune_names "$r/$py" '__pycache__' 'config-3.12*'
}

trim_node() {
  local r=$1
  trim_common "$r"
  prune "$r" usr/local/include usr/local/share \
    usr/local/lib/node_modules/npm usr/local/lib/node_modules/corepack \
    usr/local/bin/npm usr/local/bin/npx usr/local/bin/corepack \
    usr/local/bin/yarn usr/local/bin/yarnpkg
  prune_names "$r/opt" 'yarn*'
}

trim_postgres() {
  local r=$1
  trim_common "$r"
  prune "$r" usr/local/include usr/local/lib/pkgconfig usr/local/lib/postgresql/pgxs \
    usr/local/bin/pgbench usr/local/bin/ecpg usr/local/share/postgresql/man
  prune_names "$r/usr/local/lib" '*.a'
}

build() {
  local engine=$1 src=${SOURCE[$1]} dest="images/$1/rootfs"

  if [ ! -d "$dest/usr" ] || [ "$FRESH" = 1 ]; then
    echo "== $engine: exporting $src"
    sudo rm -rf "$dest"
    mkdir -p "$dest"
    sudo crane export "$src" - | sudo tar -x -C "$dest"
  else
    echo "== $engine: reusing existing export"
  fi

  if [ "$engine" = postgres ]; then
    if ! sudo test -x "$dest/usr/local/bin/postgres"; then
      echo "postgres export is incomplete (no server binary)."
      echo "Run: sudo rm -rf images/postgres/rootfs && ./scripts/build-images.sh"
      exit 1
    fi
    mkdir -p build
    gcc -static -O2 -Wall engines/postgres/kestrel-drop.c -o build/kestrel-drop
    echo "   built static helper: build/kestrel-drop"
  fi

  local before
  before=$(size "$dest")

  case $engine in
    mysql)
      trim_mysql "$dest"
      sudo install -m 755 engines/mysql/kestrel-sandbox "$dest/usr/local/bin/kestrel-sandbox"
      ;;
    python)
      trim_python "$dest"
      sudo mkdir -p "$dest/www"
      echo "<h1>Hello from KESTREL Python</h1>" | sudo tee "$dest/www/index.html" > /dev/null
      ;;
    node)
      trim_node "$dest"
      ;;
    postgres)
      trim_postgres "$dest"
      sudo install -m 755 engines/postgres/kestrel-sandbox "$dest/usr/local/bin/kestrel-sandbox"
      sudo install -m 755 build/kestrel-drop "$dest/usr/local/bin/kestrel-drop"
      ;;
  esac

  echo "   size: $before -> $(size "$dest")"
}

for engine in $ENGINE_IMAGES; do build "$engine"; done

echo
echo "Final sizes on disk (extracted, not download):"
for engine in $ENGINE_IMAGES; do
  printf '  %-9s %s\n' "$engine" "$(size "images/$engine/rootfs")"
done
