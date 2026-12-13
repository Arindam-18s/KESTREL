#!/usr/bin/env python3
"""kestrel-priv: the only part of KESTREL that runs as root.

scripts/install-priv.sh copies this file to /usr/local/lib/kestrel/kestrel-priv
(owned by root) and lets the API user run exactly this file through sudo.
Nothing here runs a shell. Each command checks its arguments, and the command a
sandbox runs comes from config.json, which only the installer writes.
"""
import argparse
import json
import os
import re
import shutil
import signal
import subprocess
import sys
from pathlib import Path

LIB = Path("/usr/local/lib/kestrel")
CONFIG_FILE = LIB / "config.json"
if not CONFIG_FILE.exists():
    sys.exit("kestrel-priv: not installed. Run ./scripts/install-priv.sh")
CONFIG = json.loads(CONFIG_FILE.read_text())
RUNTIME = LIB / "kestrel-runtime"
ROOT = Path(CONFIG["root"])
CONTAINERS = ROOT / "containers"
LOGS = ROOT / "logs"
ENGINES = CONFIG["engines"]
OWNER_UID = int(CONFIG.get("owner", {}).get("uid", -1))
OWNER_GID = int(CONFIG.get("owner", {}).get("gid", -1))
WORKSPACE_ROOTS = [Path(os.path.realpath(p)) for p in CONFIG.get("workspaceRoots", [])]
DENY_PARTS = {".ssh", ".gnupg", ".aws", ".kube"}
DENY_TREES = [Path(p) for p in ("/etc", "/root", "/proc", "/sys", "/dev", "/boot", "/usr",
                                 "/var", "/bin", "/sbin", "/lib", "/lib64", "/run", "/snap", "/opt")]
CGROUP = Path("/sys/fs/cgroup")
BRIDGE = "kbr0"
UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
NAME = re.compile(r"[a-z][a-z0-9]{1,15}")
HEX24 = re.compile(r"[0-9a-f]{24}")
SANDBOX_IP = re.compile(r"10\.200\.0\.(\d{1,3})")
os.environ["PATH"] = "/usr/sbin:/usr/bin:/sbin:/bin"


def die(msg):
    print(f"kestrel-priv: {msg}", file=sys.stderr)
    sys.exit(2)


def run(*args, check=True):
    p = subprocess.run(args, capture_output=True, text=True)
    if check and p.returncode != 0:
        die(f"{args[0]} failed: {(p.stderr or p.stdout).strip()}")
    return p.returncode == 0


def in_range(value, lo, hi, what):
    if value is None or not lo <= value <= hi:
        die(f"{what} must be {lo} to {hi}")
    return value


def is_runtime(pid):
    try:
        return Path(f"/proc/{pid}/cmdline").read_bytes().split(b"\0")[0] == str(RUNTIME).encode()
    except OSError:
        return False


def runtime_pid(value):
    pid = in_range(value, 2, 2**22, "pid")
    if not is_runtime(pid):
        die(f"pid {pid} is not a KESTREL runtime")
    return pid


def container_pid(runtime):
    d = CGROUP / f"kestrel-{runtime}"
    procs = (d / "cgroup.procs").read_text().split() if d.is_dir() else []
    if not procs:
        die("sandbox has no running processes")
    return int(procs[0])


def remove_tree(path: Path):
    if path.is_symlink() or path.is_file():
        path.unlink()
        return
    merged = path / "merged"
    if str(merged) in Path("/proc/mounts").read_text():
        run("umount", "-l", str(merged), check=False)
    if path.is_dir():
        shutil.rmtree(path)


def kill_quietly(pid):
    try:
        os.kill(pid, signal.SIGKILL)
        return 1
    except OSError:
        return 0


def cmd_setup(_):
    if not Path(f"/sys/class/net/{BRIDGE}").exists():
        run("ip", "link", "add", BRIDGE, "type", "bridge")
        run("ip", "addr", "add", "10.200.0.1/24", "dev", BRIDGE)
        run("ip", "link", "set", BRIDGE, "up")
    Path("/proc/sys/net/ipv4/ip_forward").write_text("1")
    rules = [
        ("nat", "POSTROUTING", ["-s", "10.200.0.0/24", "!", "-o", BRIDGE, "-j", "MASQUERADE"]),
        ("filter", "FORWARD", ["-i", BRIDGE, "-j", "ACCEPT"]),
        ("filter", "FORWARD", ["-o", BRIDGE, "-j", "ACCEPT"]),
    ]
    for table, chain, spec in rules:
        if not run("iptables", "-t", table, "-C", chain, *spec, check=False):
            run("iptables", "-t", table, "-A", chain, *spec)
    print("ok")


def cmd_cleanup(_):
    killed = 0
    for d in sorted(CGROUP.glob("kestrel-*")):
        for pid in (d / "cgroup.procs").read_text().split():
            killed += kill_quietly(int(pid))
        owner = d.name.removeprefix("kestrel-")
        if owner.isdigit() and is_runtime(int(owner)):
            killed += kill_quietly(int(owner))
    for d in sorted(CGROUP.glob("kestrel-*")):
        try:
            d.rmdir()
        except OSError:
            pass
    for link in Path("/sys/class/net").iterdir():
        if re.fullmatch(r"hv\d+", link.name):
            run("ip", "link", "del", link.name, check=False)
    if CONTAINERS.is_dir():
        for child in CONTAINERS.iterdir():
            remove_tree(child)
    if LOGS.is_dir():
        for child in LOGS.iterdir():
            remove_tree(child)
    print(killed)


def validate_workspace(raw, uid, gid):
    if not Path(raw).is_absolute():
        die("workspace must be an absolute path")
    if uid != OWNER_UID or gid != OWNER_GID or uid == 0:
        die("uid and gid must be the owner of this KESTREL installation")
    real = Path(os.path.realpath(raw))
    if not real.is_dir():
        die("workspace is not a folder")
    if real == Path("/"):
        die("workspace cannot be the filesystem root")
    if not any(real == r or r in real.parents for r in WORKSPACE_ROOTS):
        die("workspace is outside the folders allowed at install time")
    for tree in DENY_TREES:
        if real == tree or tree in real.parents:
            die(f"workspace cannot be inside {tree}")
    if DENY_PARTS.intersection(real.parts):
        die("workspace cannot be a credentials folder")
    if os.stat(real).st_uid != uid:
        die("workspace must belong to you")
    return real


def cmd_start(a):
    eng = ENGINES.get(a.engine)
    if eng is None:
        die(f"unknown engine {a.engine}")
    if not UUID.fullmatch(a.sandbox):
        die("bad sandbox id")
    if not NAME.fullmatch(a.name):
        die("bad name")
    m = SANDBOX_IP.fullmatch(a.ip)
    if not m or not 2 <= int(m.group(1)) <= 254:
        die("ip must be 10.200.0.2 to 10.200.0.254")

    overlay = CONTAINERS / a.sandbox
    log = LOGS / f"{a.sandbox}.log"
    if Path(a.overlay).resolve() != overlay.resolve():
        die("overlay must be containers/<sandbox id>")
    if Path(a.log).resolve() != log.resolve():
        die("log must be logs/<sandbox id>.log")
    if overlay.is_symlink() or not overlay.is_dir():
        die("overlay folder is missing or is a symlink")

    in_range(a.memory_mb, 8, 4096, "memory")
    in_range(a.cpu, 1, 1000, "cpu")
    in_range(a.pids, 1, 4096, "pids")

    values = {}
    if eng["kind"] == "database":
        if a.database != f"{a.name}_db" or a.user != a.name:
            die("database must be <name>_db and user must be <name>")
        if not (HEX24.fullmatch(a.password or "") and HEX24.fullmatch(a.root_password or "")):
            die("passwords must be 24 hex characters")
        values.update({"{database}": a.database, "{user}": a.user,
                       "{password}": a.password, "{rootPassword}": a.root_password})

    bind_args = []
    if eng.get("workspace"):
        if not a.bind:
            die("this engine needs --bind WORKSPACE, --uid and --gid")
        real = validate_workspace(a.bind, a.uid, a.gid)
        values.update({"{uid}": str(a.uid), "{gid}": str(a.gid)})
        bind_args = ["--bind", str(real)]
    elif a.bind:
        die("this engine does not take a workspace")

    command = [values.get(p, p) for p in eng["command"]]
    argv = [str(RUNTIME), "run",
            "--memory", f"{a.memory_mb}M", "--cpu", str(a.cpu), "--pids", str(a.pids),
            "--ip", a.ip, "--rootfs", str(ROOT / eng["rootfs"]), "--overlay", str(overlay),
            *bind_args, *command]
    with open(log, "ab") as out:
        proc = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=out, stderr=out,
                                start_new_session=True, cwd="/")
    print(proc.pid)


def cmd_signal(a):
    pid = runtime_pid(a.pid)
    sig = signal.SIGTERM if a.sig == "TERM" else signal.SIGKILL
    try:
        os.killpg(pid, sig)
    except ProcessLookupError:
        os.kill(pid, sig)
    print("sent")


def cmd_limits(a):
    pid = runtime_pid(a.pid)
    d = CGROUP / f"kestrel-{pid}"
    if not d.is_dir():
        die("sandbox cgroup not found")
    if a.memory_bytes is not None:
        in_range(a.memory_bytes, 8 * 1024**2, 64 * 1024**3, "memory")
        (d / "memory.max").write_text(str(a.memory_bytes))
    if a.cpu is not None:
        cpu = in_range(a.cpu, 1, 1000, "cpu")
        (d / "cpu.max").write_text(f"{cpu * 1000} 100000")
    print("ok")


def cmd_bandwidth(a):
    pid = runtime_pid(a.pid)
    cpid = container_pid(pid)
    iface = f"hv{cpid}"
    if not Path(f"/sys/class/net/{iface}").exists():
        die("sandbox network is not ready")
    if a.mbit == "none":
        run("tc", "qdisc", "del", "dev", iface, "root", check=False)
        run("nsenter", "-t", str(cpid), "-n", "tc", "qdisc", "del", "dev", "eth0", "root", check=False)
    else:
        mbit = in_range(int(a.mbit) if a.mbit.isdigit() else None, 1, 1000, "bandwidth")
        rate, burst = f"{mbit}mbit", f"{max(32, mbit * 8)}kbit"
        run("tc", "qdisc", "replace", "dev", iface, "root", "tbf",
            "rate", rate, "burst", burst, "latency", "200ms")
        run("nsenter", "-t", str(cpid), "-n", "tc", "qdisc", "replace", "dev", "eth0", "root",
            "tbf", "rate", rate, "burst", burst, "latency", "200ms")
    print("ok")


def cmd_remove(a):
    p = Path(a.path)
    if p.name in ("", ".", "..") or p.parent.is_symlink():
        die("refusing to remove that path")
    if p.parent.resolve() not in (CONTAINERS.resolve(), LOGS.resolve()):
        die("remove only deletes sandbox folders and logs")
    remove_tree(p)
    print("removed")


def main():
    if os.geteuid() != 0:
        die("run through sudo; the API calls this automatically")

    ap = argparse.ArgumentParser(prog="kestrel-priv")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("setup").set_defaults(fn=cmd_setup)
    sub.add_parser("cleanup").set_defaults(fn=cmd_cleanup)

    s = sub.add_parser("start")
    s.add_argument("--engine", required=True)
    s.add_argument("--sandbox", required=True)
    s.add_argument("--name", required=True)
    s.add_argument("--ip", required=True)
    s.add_argument("--overlay", required=True)
    s.add_argument("--log", required=True)
    s.add_argument("--memory-mb", type=int, required=True)
    s.add_argument("--cpu", type=int, required=True)
    s.add_argument("--pids", type=int, required=True)
    s.add_argument("--database")
    s.add_argument("--user")
    s.add_argument("--password")
    s.add_argument("--root-password")
    s.add_argument("--bind")
    s.add_argument("--uid", type=int)
    s.add_argument("--gid", type=int)
    s.set_defaults(fn=cmd_start)

    g = sub.add_parser("signal")
    g.add_argument("pid", type=int)
    g.add_argument("sig", choices=["TERM", "KILL"])
    g.set_defaults(fn=cmd_signal)

    lim = sub.add_parser("limits")
    lim.add_argument("pid", type=int)
    lim.add_argument("--memory-bytes", type=int)
    lim.add_argument("--cpu", type=int)
    lim.set_defaults(fn=cmd_limits)

    bw = sub.add_parser("bandwidth")
    bw.add_argument("pid", type=int)
    bw.add_argument("mbit")
    bw.set_defaults(fn=cmd_bandwidth)

    rm = sub.add_parser("remove")
    rm.add_argument("path")
    rm.set_defaults(fn=cmd_remove)

    args = ap.parse_args()
    args.fn(args)


if __name__ == "__main__":
    main()
