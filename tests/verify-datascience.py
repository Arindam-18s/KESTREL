#!/usr/bin/env python3
"""Checks the data workbench end to end: code runs as your user, output files
land in your chosen folder, the folder keeps them after the sandbox is deleted,
and nothing is left running."""
import json
import os
import time
import urllib.error
import urllib.request
from pathlib import Path

API = "http://127.0.0.1:3001/api"
NAME = "dsdemo"
WS = Path.home() / "kestrel-ds-test"
ROOT = Path(__file__).resolve().parent.parent
results = []


def check(ok, label):
    results.append(bool(ok))
    print(("PASS  " if ok else "FAIL  ") + label)


def call(method, path, body=None, base=API, timeout=60):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(base + path, data=data, method=method,
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        return json.loads(e.read() or b"{}")


def live():
    return [s for s in call("GET", "/sandboxes")["sandboxes"]
            if s["name"] == NAME and s["status"] != "stopping"]


def finish():
    print(f"\n{sum(results)} passed, {len(results) - sum(results)} failed")
    raise SystemExit(0 if results and all(results) else 1)


def main():
    for s in live():
        call("POST", f"/sandboxes/{s['id']}/stop")
    time.sleep(4)

    WS.mkdir(parents=True, exist_ok=True)
    for f in ("squares.csv", "squares.png"):
        (WS / f).unlink(missing_ok=True)

    made = call("POST", "/sandboxes", {"engine": "datascience", "name": NAME,
                                       "workspace": str(WS), "ttlMinutes": 30})
    check(made.get("success"), f"create: {made.get('error', 'ok')}")
    if not made.get("success"):
        finish()
    sid = made["sandbox"]["id"]

    port = None
    for _ in range(120):
        cur = live()
        if cur and cur[0]["status"] == "ready":
            port = cur[0]["hostPort"]
            break
        time.sleep(2)
    check(port is not None, "workbench is ready")
    if port is None:
        call("POST", f"/sandboxes/{sid}/stop")
        finish()

    base = f"http://127.0.0.1:{port}"
    page = urllib.request.urlopen(base + "/", timeout=10).read().decode()
    check("Python data workbench" in page, "workbench page loads")

    code = (
        "import os, numpy as np, pandas as pd, matplotlib\n"
        "matplotlib.use('Agg')\n"
        "import matplotlib.pyplot as plt\n"
        "df = pd.DataFrame({'x': range(5), 'y': np.arange(5) ** 2})\n"
        "df.to_csv('squares.csv', index=False)\n"
        "plt.plot(df.x, df.y); plt.savefig('squares.png')\n"
        "print('uid', os.getuid(), 'rows', len(df), 'numpy', np.__version__, 'pandas', pd.__version__)\n"
    )
    run = call("POST", "/run", {"code": code}, base=base, timeout=120)
    out = run.get("stdout", "")
    check(run.get("ok") is True, f"code ran (exit {run.get('exitCode')})")
    check(f"uid {os.getuid()} " in out, "code runs as your user, not root")
    check("rows 5" in out, "numpy and pandas import and run")
    check((WS / "squares.csv").exists() and (WS / "squares.png").exists(),
          "output files appear in your folder")
    if (WS / "squares.csv").exists():
        check((WS / "squares.csv").stat().st_uid == os.getuid(), "output files are owned by you")
    check(any((WS / "kestrel-runs").glob("run-*.py")), "the code you ran is saved in kestrel-runs/")
    listed = [f["name"] for f in call("GET", "/api/files", base=base)["files"]]
    check("squares.png" in listed, "workbench file list shows the plot")

    call("POST", f"/sandboxes/{sid}/stop")
    for _ in range(30):
        if not any(s["id"] == sid for s in call("GET", "/sandboxes")["sandboxes"]):
            break
        time.sleep(1)
    check(not any(s["id"] == sid for s in call("GET", "/sandboxes")["sandboxes"]),
          "sandbox deleted")
    check((WS / "squares.csv").exists(), "your file survives the sandbox being deleted")
    check(not (ROOT / "containers" / sid).exists(), "container folder removed")
    leftovers = [d for d in os.listdir("/sys/fs/cgroup") if d.startswith("kestrel-")]
    check(not leftovers, "no cgroups left behind")
    finish()


if __name__ == "__main__":
    main()
