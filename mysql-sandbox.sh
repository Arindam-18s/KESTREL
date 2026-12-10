#!/usr/bin/env bash
# Launch an isolated MySQL sandbox with its own database and account.
# Usage: ./mysql-sandbox.sh <name>
set -euo pipefail
cd "$(dirname "$0")"

NAME="${1:?usage: ./mysql-sandbox.sh <name>}"
API=http://127.0.0.1:3001/api
mkdir -p sandboxes

RESP=$(curl -s -X POST "$API/workloads" -H 'Content-Type: application/json' \
  -d "{\"profile\":\"mysql-sandbox\",\"name\":\"$NAME\"}")

RESP="$RESP" python3 - "$NAME" <<'PY'
import json, os, sys
d = json.loads(os.environ["RESP"])
if not d.get("success"):
    sys.exit("launch failed: " + d.get("error", "unknown error"))
w, s = d["workload"], d["workload"]["sandbox"]
path = f"sandboxes/{sys.argv[1]}.env"
with open(path, "w") as f:
    f.write(
        f"SB_ID={w['id']}\nSB_IP={w['ip']}\nSB_PORT={w['hostPort']}\n"
        f"SB_DB={s['database']}\nSB_USER={s['user']}\n"
        f"SB_PASS={s['password']}\nSB_ROOT_PASS={s['rootPassword']}\n"
    )
os.chmod(path, 0o600)
PY

. "sandboxes/$NAME.env"
echo "Starting '$NAME' on 127.0.0.1:$SB_PORT. The first start takes about a minute..."

READY=0
for _ in $(seq 1 120); do
  if MYSQL_PWD="$SB_PASS" mysql -h127.0.0.1 -P"$SB_PORT" -u"$SB_USER" "$SB_DB" -e 'SELECT 1' >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 1
done

if [ "$READY" != 1 ]; then
  echo "Sandbox '$NAME' did not come up. Check the backend terminal for errors."
  exit 1
fi

echo "Ready: $NAME"
echo "  connect: MYSQL_PWD='$SB_PASS' mysql -h127.0.0.1 -P$SB_PORT -u$SB_USER $SB_DB"
echo "  saved:   sandboxes/$NAME.env"
