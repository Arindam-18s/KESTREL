#!/usr/bin/env bash
# KESTREL demo: image size, isolation, shared storage, enforced limits,
# bandwidth caps, and right-sizing.
cd "$(dirname "$0")" || exit 1
API=http://127.0.0.1:3001/api

section() { printf '\n== %s ==\n' "$1"; }

field() {
  curl -s "$API/workloads" | python3 -c "
import sys, json
ws = [w for w in json.load(sys.stdin)['workloads'] if w['id'] == '$1']
print(ws[0].get('$2', '') if ws else '')"
}

launch() {
  curl -s -X POST "$API/workloads" -H 'Content-Type: application/json' \
    -d "{\"profile\":\"$1\",\"name\":\"$2\"}" |
    python3 -c 'import sys, json; print(json.load(sys.stdin)["workload"]["id"])'
}

# The container's own PID is the first process in its cgroup
container_pid() {
  sudo head -1 "/sys/fs/cgroup/kestrel-$(field "$1" pid)/cgroup.procs"
}

mbit() {
  curl -s -o /dev/null --max-time 60 -w '%{speed_download}' "$1" |
    awk '{ printf "%.2f Mbit/s", $1 * 8 / 1000000 }'
}

section "1. Image size on disk"
sudo du -sh images/python/rootfs images/node/rootfs

section "2. Two containers from one shared image"
A=$(launch python-app demo-a)
B=$(launch python-app demo-b)
sleep 3
for id in $A $B; do
  echo "$(field $id name): IP $(field $id ip), $(field $id url)"
done
URL_A=$(field $A url)

section "3. Isolation: separate filesystems over one image"
PA=$(container_pid $A)
PB=$(container_pid $B)
echo "only in demo-a" | sudo tee /proc/$PA/root/www/note.txt > /dev/null
echo "demo-a sees:  $(sudo ls /proc/$PA/root/www | tr '\n' ' ')"
echo "demo-b sees:  $(sudo ls /proc/$PB/root/www | tr '\n' ' ')"
echo "shared image: $(sudo ls images/python/rootfs/www | tr '\n' ' ')"
echo "demo-a stores on disk: $(sudo ls containers/$A/upper/www | tr '\n' ' ')"

section "4. Limits enforced by the kernel"
for id in $A $B; do
  rp=$(field $id pid)
  echo "$(field $id name): memory.max=$(cat /sys/fs/cgroup/kestrel-$rp/memory.max)  cpu.max=$(cat /sys/fs/cgroup/kestrel-$rp/cpu.max)"
done

section "5. Bandwidth cap on demo-a (4 MB download)"
sudo dd if=/dev/zero of=images/python/rootfs/www/big.bin bs=1M count=4 status=none
echo "unlimited:      $(mbit $URL_A/big.bin)"
curl -s -X PATCH "$API/workloads/$A/bandwidth" -H 'Content-Type: application/json' -d '{"mbit":2}' > /dev/null
echo "capped to 2:    $(mbit $URL_A/big.bin)"
curl -s -X PATCH "$API/workloads/$A/bandwidth" -H 'Content-Type: application/json' -d '{"mbit":null}' > /dev/null
sudo rm -f images/python/rootfs/www/big.bin

section "6. Right-size demo-b (it is idle)"
for _ in 1 2 3 4 5 6; do field $B name > /dev/null; sleep 1; done
curl -s -X POST "$API/workloads/$B/right-size" | python3 -c '
import sys, json
d = json.load(sys.stdin)
if d.get("success"):
    print("before:", d["before"])
    print("after: ", d["after"])
else:
    print("error:", d.get("error"))'

section "7. Stop both containers"
for id in $A $B; do
  curl -s -X POST "$API/workloads/$id/stop" > /dev/null
done
sleep 3
echo "containers folder entries left: $(ls containers | wc -l)"
