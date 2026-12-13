#!/usr/bin/env bash
# PostgreSQL sandbox checks: data, login isolation, network isolation, cleanup.
set -uo pipefail
cd "$(dirname "$0")/.."

API=http://127.0.0.1:3001/api
PASS=0
FAIL=0
ok()  { echo "PASS  $1"; PASS=$((PASS + 1)); }
bad() { echo "FAIL  $1"; FAIL=$((FAIL + 1)); }
sudo -v || exit 1

# Read a field of a live sandbox by name. Dotted paths reach nested fields.
get() {
  curl -s "$API/sandboxes" | python3 -c '
import sys, json
for s in json.load(sys.stdin)["sandboxes"]:
    if s["name"] == sys.argv[1] and s["status"] != "stopping":
        v = s
        for k in sys.argv[2].split("."):
            v = v.get(k) if isinstance(v, dict) else None
        print("" if v is None else v)
        break' "$1" "$2"
}

create() {
  curl -s -X POST "$API/sandboxes" -H 'Content-Type: application/json' \
    -d "{\"name\":\"$1\",\"engine\":\"postgres\",\"template\":\"shop\",\"ttlMinutes\":30}" > /dev/null
}

stop_all() {
  for n in pga pgb; do
    id=$(get "$n" id)
    [ -n "$id" ] && curl -s -X POST "$API/sandboxes/$id/stop" > /dev/null
  done
}

pid_for_ip() {
  for d in /sys/fs/cgroup/kestrel-*; do
    p=$(sudo head -1 "$d/cgroup.procs" 2>/dev/null)
    [ -n "$p" ] || continue
    if sudo nsenter -t "$p" -n ip -4 -o addr show eth0 2>/dev/null | grep -q " $1/"; then
      echo "$p"
      return 0
    fi
  done
  return 1
}

stop_all
sleep 4
echo "Starting two PostgreSQL sandboxes (about a minute)..."
create pga
create pgb
for n in pga pgb; do
  for _ in $(seq 1 120); do
    [ "$(get "$n" status)" = ready ] && break
    sleep 2
  done
  if [ "$(get "$n" status)" != ready ]; then
    echo "FAIL  $n did not become ready"
    stop_all
    exit 1
  fi
done

A_URL=$(get pga connect.url)
A_IP=$(get pga ip)
B_IP=$(get pgb ip)
B_DB=$(get pgb database)

echo
echo "== Data"
if psql "$A_URL" -tAc 'SELECT COUNT(*) FROM customers' 2>/dev/null | grep -qx 3; then
  ok "control: pga reads its own customers table"
else
  bad "control: pga reads its own customers table"
fi

echo
echo "== Login isolation"
if psql "$A_URL" -tAc 'SELECT datname FROM pg_database' 2>/dev/null | grep -qx "$B_DB"; then
  bad "pga can see pgb's database"
else
  ok "pga cannot see pgb's database"
fi

echo
echo "== Network isolation"
PA=$(pid_for_ip "$A_IP")
if [ -z "$PA" ]; then
  bad "could not find pga's container"
else
  if sudo nsenter -t "$PA" -n timeout 3 bash -c "echo > /dev/tcp/$A_IP/5432" 2>/dev/null; then
    ok "control: pga reaches its own port 5432"
  else
    bad "control: pga reaches its own port 5432"
  fi
  if sudo nsenter -t "$PA" -n timeout 3 bash -c "echo > /dev/tcp/$B_IP/5432" 2>/dev/null; then
    bad "pga reached pgb's container at $B_IP"
  else
    ok "pga cannot reach pgb's container at $B_IP"
  fi
fi

echo
echo "== Cleanup"
stop_all
sleep 6
if ls /sys/fs/cgroup | grep -q kestrel; then
  bad "cgroups left behind"
else
  ok "no cgroups left behind"
fi

echo
echo "$PASS passed, $FAIL failed"
[ "$FAIL" = 0 ]
