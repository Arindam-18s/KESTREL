#!/usr/bin/env bash
# Checks isolation and bandwidth caps against the running backend.
#   ./tests/verify.sh
set -uo pipefail
cd "$(dirname "$0")/.."

API=http://127.0.0.1:3001/api
PASS=0
FAIL=0
ok()  { echo "PASS  $1"; PASS=$((PASS + 1)); }
bad() { echo "FAIL  $1"; FAIL=$((FAIL + 1)); }

sudo -v || exit 1

# Read one field of a live sandbox by name
get() {
  curl -s "$API/sandboxes" | python3 -c '
import sys, json
for s in json.load(sys.stdin)["sandboxes"]:
    if s["name"] == sys.argv[1] and s["status"] != "stopping":
        v = s.get(sys.argv[2])
        print("" if v is None else v)
        break' "$1" "$2"
}

create() {  # name engine template
  curl -s -X POST "$API/sandboxes" -H 'Content-Type: application/json' \
    -d "{\"name\":\"$1\",\"engine\":\"$2\",\"template\":\"${3:-shop}\",\"ttlMinutes\":30}" > /dev/null
}

wait_ready() {  # name
  for _ in $(seq 1 120); do
    [ "$(get "$1" status)" = "ready" ] && return 0
    sleep 2
  done
  return 1
}

# Find a container's init PID from its IP address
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

# Start from a clean slate
for n in vtalpha vtbeta vtweb; do
  id=$(get "$n" id)
  [ -n "$id" ] && curl -s -X POST "$API/sandboxes/$id/stop" > /dev/null
done
sleep 4

echo "Starting three test sandboxes (about a minute)..."
create vtalpha mysql shop
create vtbeta mysql shop
create vtweb python
if ! { wait_ready vtalpha && wait_ready vtbeta && wait_ready vtweb; }; then
  echo "FAIL  sandboxes did not become ready"
  exit 1
fi

A_IP=$(get vtalpha ip); A_PORT=$(get vtalpha hostPort)
A_USER=$(get vtalpha user); A_PASS=$(get vtalpha password); A_DB=$(get vtalpha database)
B_IP=$(get vtbeta ip); B_DB=$(get vtbeta database)

echo
echo "== Database isolation"
if MYSQL_PWD="$A_PASS" mysql -h127.0.0.1 -P"$A_PORT" -u"$A_USER" "$A_DB" -N \
     -e 'SELECT COUNT(*) FROM customers' 2>/dev/null | grep -qx 3; then
  ok "control: alpha reads its own customers table"
else
  bad "control: alpha reads its own customers table"
fi

if MYSQL_PWD="$A_PASS" mysql -h127.0.0.1 -P"$A_PORT" -u"$A_USER" -N -e 'SHOW DATABASES' 2>/dev/null \
     | grep -qx "$B_DB"; then
  bad "alpha can see beta's database in SHOW DATABASES"
else
  ok "alpha cannot see beta's database in SHOW DATABASES"
fi

if MYSQL_PWD="$A_PASS" mysql -h127.0.0.1 -P"$A_PORT" -u"$A_USER" \
     -e "SELECT COUNT(*) FROM $B_DB.customers" > /dev/null 2>&1; then
  bad "alpha queries beta's tables"
else
  ok "alpha cannot query beta's tables"
fi

echo
echo "== Network isolation"
PA=$(pid_for_ip "$A_IP")
if [ -z "$PA" ]; then
  bad "could not find alpha's container"
else
  if sudo nsenter -t "$PA" -n timeout 3 bash -c "echo > /dev/tcp/$A_IP/3306" 2>/dev/null; then
    ok "control: alpha reaches its own port 3306"
  else
    bad "control: alpha reaches its own port 3306"
  fi
  if sudo nsenter -t "$PA" -n timeout 3 bash -c "echo > /dev/tcp/$B_IP/3306" 2>/dev/null; then
    bad "alpha reached beta's container at $B_IP"
  else
    ok "alpha cannot reach beta's container at $B_IP"
  fi
fi

echo
echo "== Bandwidth cap (python sandbox, 4 MB file)"
W_ID=$(get vtweb id); W_IP=$(get vtweb ip); W_PORT=$(get vtweb hostPort)
PW=$(pid_for_ip "$W_IP")
if [ -z "$PW" ]; then
  bad "could not find the web container"
else
  sudo dd if=/dev/zero of="/proc/$PW/root/www/big.bin" bs=1M count=4 status=none
fi

speed() {
  curl -s -o /dev/null --max-time 60 -w '%{speed_download}' "http://127.0.0.1:$W_PORT/big.bin"
}
set_mbit() {
  curl -s -X POST "$API/sandboxes/$W_ID/bandwidth" -H 'Content-Type: application/json' \
    -d "{\"mbit\":$1}" > /dev/null
}

U1=$(speed)
set_mbit 2
C=$(speed)
set_mbit null
U2=$(speed)
echo "      unlimited: $U1 B/s   capped at 2 Mbit/s: $C B/s   unlimited again: $U2 B/s"

if python3 - "$U1" "$C" "$U2" <<'PY'
import sys
u1, c, u2 = map(float, sys.argv[1:4])
sys.exit(0 if 150_000 <= c <= 300_000 and u1 > 3 * c and u2 > 3 * c else 1)
PY
then
  ok "2 Mbit cap holds near 250 KB/s and lifts again"
else
  bad "bandwidth cap did not behave as expected"
fi

echo
echo "== Cleanup"
for n in vtalpha vtbeta vtweb; do
  id=$(get "$n" id)
  [ -n "$id" ] && curl -s -X POST "$API/sandboxes/$id/stop" > /dev/null
done
sleep 6
LEFT=$(ls containers 2>/dev/null | wc -l)
[ "$LEFT" = 0 ] && ok "no container folders left" || bad "$LEFT container folder(s) left"
ls /sys/fs/cgroup | grep -q kestrel && bad "cgroups left behind" || ok "no cgroups left behind"

echo
echo "$PASS passed, $FAIL failed"
[ "$FAIL" = 0 ]
