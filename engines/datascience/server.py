#!/usr/bin/env python3
"""KESTREL data workbench. Runs inside the sandbox as the workspace owner.

Serves a page where you write Python, runs it in /work (the folder you chose on
the host), and shows the output, the files it wrote, and any plots.
"""
import html
import json
import mimetypes
import os
import subprocess
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote

WORK = Path("/work")
RUNS = WORK / "kestrel-runs"
PYTHON = "/usr/local/bin/python3"
RUN_TIMEOUT = 60
MAX_CODE = 200_000
MAX_OUTPUT = 200_000
MAX_FILES = 500

EXAMPLE = """import numpy as np
import pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

rng = np.random.default_rng(1)
df = pd.DataFrame({"day": np.arange(60), "sales": rng.poisson(20, 60)})
df["rolling"] = df["sales"].rolling(7).mean()
df.to_csv("sales.csv", index=False)

plt.figure(figsize=(7, 3.5))
plt.plot(df["day"], df["sales"], alpha=0.4, label="sales")
plt.plot(df["day"], df["rolling"], label="7-day average")
plt.legend()
plt.tight_layout()
plt.savefig("sales.png", dpi=120)

print(df.describe().round(2))
"""

ENV = {
    "HOME": "/work",
    "PATH": "/usr/local/bin:/usr/bin:/bin",
    "PYTHONPATH": "/opt/ds/site",
    "PYTHONDONTWRITEBYTECODE": "1",
    "PYTHONUNBUFFERED": "1",
    "MPLBACKEND": "Agg",
    "MPLCONFIGDIR": "/tmp/mpl",
}

PAGE = r"""<!doctype html>
<html><head><meta charset="utf-8"><title>KESTREL workbench</title>
<style>
body{font-family:system-ui,sans-serif;background:#f5f4fc;color:#262347;margin:0;padding:24px}
h1{font-size:20px;margin:0 0 4px;color:#6a4fe0}
.muted{color:#7b76a3;font-size:13px}
.grid{display:grid;grid-template-columns:1.2fr 1fr;gap:16px;margin-top:16px}
.card{background:#fff;border:1px solid #e0dbf5;border-radius:14px;padding:16px}
textarea{width:100%;min-height:360px;font:13px ui-monospace,Consolas,monospace;border:1px solid #e0dbf5;border-radius:8px;padding:10px;box-sizing:border-box;background:#faf9ff}
button{background:#7c5cff;color:#fff;border:0;border-radius:8px;padding:9px 18px;font-weight:600;cursor:pointer;margin-top:10px}
button:disabled{opacity:.5}
pre{background:#faf9ff;border:1px solid #e0dbf5;border-radius:8px;padding:10px;white-space:pre-wrap;font:12px ui-monospace,Consolas,monospace;min-height:120px;max-height:420px;overflow:auto}
a{color:#6a4fe0}
img{max-width:100%;border-radius:8px;margin-top:8px}
</style></head><body>
<h1>Python data workbench</h1>
<div class="muted">Runs in <b>/work</b>, the folder you chose. Files saved there stay after this sandbox is deleted.</div>
<div class="grid">
  <div class="card">
    <textarea id="code" spellcheck="false">__EXAMPLE__</textarea>
    <button id="run">Run</button> <span id="status" class="muted"></span>
  </div>
  <div class="card">
    <b>Output</b>
    <pre id="out">Press Run.</pre>
    <b>Files in your folder</b>
    <ul id="files" class="muted"></ul>
    <div id="plots"></div>
  </div>
</div>
<script>
const $ = (id) => document.getElementById(id);

async function refreshFiles() {
  const r = await fetch('/api/files');
  const d = await r.json();
  $('files').innerHTML = d.files.map(f =>
    `<li><a href="/files/${encodeURI(f.name)}" target="_blank">${f.name}</a> <span>${f.size} B</span></li>`
  ).join('') || '<li>none yet</li>';
  $('plots').innerHTML = d.files
    .filter(f => /\.(png|jpe?g|svg)$/i.test(f.name))
    .map(f => `<img src="/files/${encodeURI(f.name)}?t=${Date.now()}" alt="${f.name}">`)
    .join('');
}

$('run').onclick = async () => {
  $('run').disabled = true;
  $('status').textContent = 'running...';
  const r = await fetch('/run', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({code: $('code').value})
  });
  const d = await r.json();
  if (d.error) {
    $('out').textContent = d.error;
  } else {
    const status = d.timedOut
      ? `Stopped after ${d.seconds}s (time limit ${d.limit}s)`
      : `Exit ${d.exitCode} in ${d.seconds}s`;
    const err = d.stderr ? '\n--- stderr ---\n' + d.stderr : '';
    $('out').textContent = `${status}\nScript saved as ${d.script}\n\n${d.stdout}${err}`;
  }
  $('status').textContent = '';
  $('run').disabled = false;
  refreshFiles();
};

refreshFiles();
</script>
</body></html>
"""


def as_text(value):
    if value is None:
        return ""
    if isinstance(value, bytes):
        return value.decode("utf-8", errors="replace")
    return value


def list_files():
    out = []
    for root, dirs, files in os.walk(WORK):
        dirs[:] = sorted(d for d in dirs if not d.startswith("."))
        for name in sorted(files):
            if name.startswith("."):
                continue
            p = Path(root) / name
            try:
                size = p.stat().st_size
            except OSError:
                continue
            out.append({"name": str(p.relative_to(WORK)), "size": size, "mtime": p.stat().st_mtime_ns})
            if len(out) >= MAX_FILES:
                return out
    return out


def run_code(code):
    RUNS.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    script = RUNS / f"run-{stamp}.py"
    script.write_text(code, encoding="utf-8")

    before = {f["name"]: f["mtime"] for f in list_files()}
    started = time.time()
    try:
        done = subprocess.run([PYTHON, str(script)], cwd=WORK, env=ENV,
                              capture_output=True, timeout=RUN_TIMEOUT)
        exit_code, out, err, timed_out = done.returncode, done.stdout, done.stderr, False
    except subprocess.TimeoutExpired as e:
        exit_code, out, err, timed_out = None, e.stdout, e.stderr, True
    after = list_files()

    changed = [f["name"] for f in after if before.get(f["name"]) != f["mtime"]]
    return {
        "ok": exit_code == 0 and not timed_out,
        "exitCode": exit_code,
        "timedOut": timed_out,
        "limit": RUN_TIMEOUT,
        "seconds": round(time.time() - started, 2),
        "stdout": as_text(out)[-MAX_OUTPUT:],
        "stderr": as_text(err)[-MAX_OUTPUT:],
        "script": str(script.relative_to(WORK)),
        "changed": changed,
    }


class Handler(BaseHTTPRequestHandler):
    def _send(self, code, body, ctype="text/plain; charset=utf-8"):
        data = body.encode("utf-8") if isinstance(body, str) else body
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def _json(self, code, obj):
        self._send(code, json.dumps(obj), "application/json")

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/":
            page = PAGE.replace("__EXAMPLE__", html.escape(EXAMPLE))
            return self._send(200, page, "text/html; charset=utf-8")
        if path == "/api/health":
            return self._json(200, {"ok": True, "workspace": str(WORK)})
        if path == "/api/files":
            return self._json(200, {"files": list_files()})
        if path.startswith("/files/"):
            rel = unquote(path[len("/files/"):])
            target = (WORK / rel).resolve()
            if not str(target).startswith(str(WORK.resolve()) + os.sep) or not target.is_file():
                return self._send(404, "not found")
            ctype = mimetypes.guess_type(str(target))[0] or "application/octet-stream"
            return self._send(200, target.read_bytes(), ctype)
        self._send(404, "not found")

    def do_POST(self):
        if self.path != "/run":
            return self._send(404, "not found")
        length = int(self.headers.get("Content-Length", "0") or 0)
        if length > MAX_CODE + 1024:
            return self._json(413, {"error": "Code is too large (200 KB limit)"})
        try:
            body = json.loads(self.rfile.read(length) or b"{}")
        except json.JSONDecodeError:
            return self._json(400, {"error": "Bad request"})
        code = str(body.get("code", ""))
        if not code.strip():
            return self._json(400, {"error": "Write some code first"})
        self._json(200, run_code(code))

    def log_message(self, fmt, *args):
        print("[ds]", fmt % args, flush=True)


if __name__ == "__main__":
    WORK.mkdir(parents=True, exist_ok=True)
    server = ThreadingHTTPServer(("0.0.0.0", 8000), Handler)
    print("[ds] workbench listening on port 8000", flush=True)
    server.serve_forever()
