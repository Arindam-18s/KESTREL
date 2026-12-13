import express from "express";
import { execFile, execFileSync } from "node:child_process";
import { randomUUID, randomBytes } from "node:crypto";
import path from "node:path";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import { ENGINES } from "./engines.js";

const PORT = 3001;
const ROOT = path.resolve("..");
const PRIV = "/usr/local/lib/kestrel/kestrel-priv";
const CONTAINERS = path.join(ROOT, "containers");
const LOGS = path.join(ROOT, "logs");
const CGROUP_BASE = "/sys/fs/cgroup";
const SUBNET = "10.200.0";
const BRIDGE = "kbr0";
const GATEWAY = "10.200.0.1";
const APP_MAX_FILES = 5000;
const APP_MAX_BYTES = 100 * 1024 * 1024;
const SKIP_NAMES = new Set([".git", "node_modules", "__pycache__", ".venv", "venv"]);

const DEFAULT_TTL_MIN = 60;
const EXTEND_MIN = 30;
const MAX_LIFETIME_MIN = 240;
const HEADROOM = 1.2;
const HISTORY_LENGTH = 60;
const TICK_MS = 2000;
const READY_TIMEOUT_MS = 180000;
const STOP_TIMEOUT_MS = 10000;
const MAX_MBIT = 1000;

const app = express();
app.use(express.json());

const sandboxes = new Map();
const proxies = new Map();

fs.mkdirSync(CONTAINERS, { recursive: true });
fs.mkdirSync(LOGS, { recursive: true });

/* ---------- helpers ---------- */

const round = (n) => Math.round(n * 10) / 10;
const mb = (n) => n * 1024 * 1024;
const isActive = (s) => s.status === "starting" || s.status === "ready";

function readFile(p) {
  try { return fs.readFileSync(p, "utf8").trim(); } catch { return null; }
}

function readNumber(p) {
  const v = readFile(p);
  if (v === null || v === "max") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// Every root action goes through here. The helper validates its own arguments.
function priv(args, timeout = 20000) {
  try {
    return execFileSync("sudo", ["-n", PRIV, ...args], { stdio: "pipe", timeout }).toString().trim();
  } catch (e) {
    throw new Error((e.stderr?.toString() || e.message).trim());
  }
}

// A process counts as alive unless it is gone or a zombie. Root-owned
// processes cannot be probed with kill(pid, 0), so read /proc instead.
function alive(pid) {
  const stat = readFile(`/proc/${pid}/stat`);
  if (!stat) return false;
  const state = stat.slice(stat.lastIndexOf(")") + 2).charAt(0);
  return state !== "Z" && state !== "X";
}

function containerPid(s) {
  const first = (readFile(path.join(CGROUP_BASE, `kestrel-${s.pid}`, "cgroup.procs")) ?? "").split(/\s+/)[0];
  const n = Number(first);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function hostIface(s) {
  const pid = containerPid(s);
  return pid ? `hv${pid}` : null;
}

/* ---------- templates ---------- */

function listTemplates(engineName) {
  const dir = path.join(ROOT, ENGINES[engineName].templatesDir);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((f) => {
      const name = f.slice(0, -4);
      const first = (readFile(path.join(dir, f)) ?? "").split("\n")[0];
      return { engine: engineName, name, description: first.startsWith("-- ") ? first.slice(3) : name };
    });
}

function allTemplates() {
  return Object.entries(ENGINES)
    .filter(([, e]) => e.templates)
    .flatMap(([name]) => listTemplates(name));
}

function templatePath(engineName, name) {
  if (!/^[a-z0-9-]{1,32}$/.test(String(name))) return null;
  const p = path.join(ROOT, ENGINES[engineName].templatesDir, `${name}.sql`);
  return fs.existsSync(p) ? p : null;
}

/* ---------- allocation ---------- */

function allocateIp() {
  const used = new Set([...sandboxes.values()].filter(isActive).map((s) => s.ip));
  for (let i = 2; i <= 254; i++) {
    const ip = `${SUBNET}.${i}`;
    if (!used.has(ip)) return ip;
  }
  throw new Error("No free sandbox IP addresses");
}

function allocatePort(base) {
  const used = new Set([...sandboxes.values()].filter(isActive).map((s) => s.hostPort));
  let port = base;
  while (used.has(port)) port++;
  return port;
}

/* ---------- local proxies ----------
   Each sandbox answers on 127.0.0.1:<hostPort>, which WSL forwards to Windows.
   It also answers on the bridge gateway, so a linked app can reach a database
   at 10.200.0.1:<hostPort>. The database still checks its own logins. */
function startProxy(s) {
  const handler = (client) => {
    const upstream = net.connect(s.containerPort, s.ip);
    const close = () => { client.destroy(); upstream.destroy(); };
    client.on("error", close);
    upstream.on("error", close);
    client.on("close", close);
    upstream.on("close", close);
    client.pipe(upstream);
    upstream.pipe(client);
  };
  const servers = [];
  for (const host of ["127.0.0.1", GATEWAY]) {
    const server = net.createServer(handler);
    server.on("error", (e) => {
      if (host === "127.0.0.1") s.error = `Port ${s.hostPort} is not available: ${e.message}`;
      else console.error(`[KESTREL] gateway ${GATEWAY}:${s.hostPort} unavailable: ${e.message}`);
    });
    server.listen(s.hostPort, host);
    servers.push(server);
  }
  proxies.set(s.id, servers);
}

function stopProxy(s) {
  for (const server of proxies.get(s.id) ?? []) server.close();
  proxies.delete(s.id);
}

/* ---------- Python apps ---------- */

function hostResolvers() {
  const servers = (readFile("/etc/resolv.conf") ?? "")
    .split("\n")
    .map((l) => l.trim().split(/\s+/))
    .filter(([k, v]) => k === "nameserver" && v && !v.startsWith("127."))
    .map(([, v]) => v);
  return servers.length ? servers : ["1.1.1.1", "8.8.8.8"];
}

function measureApp(dir) {
  let bytes = 0;
  let files = 0;
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      if (SKIP_NAMES.has(entry.name) || entry.isSymbolicLink()) continue;
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (entry.isFile()) {
        files++;
        bytes += fs.statSync(p).size;
      }
    }
  };
  walk(dir);
  return { bytes, files };
}

function prepareApp(body) {
  const src = String(body.source ?? "").trim();
  if (!path.isAbsolute(src)) {
    return { error: "App folder must be an absolute path, such as /home/you/projects/myapp" };
  }
  let stat;
  try { stat = fs.statSync(src); } catch { return { error: `No folder at ${src}` }; }
  if (!stat.isDirectory()) return { error: `${src} is not a folder` };
  if (!fs.existsSync(path.join(src, "app.py"))) {
    return { error: "The folder needs an app.py that defines `app`" };
  }
  const { bytes, files } = measureApp(src);
  if (files > APP_MAX_FILES) return { error: `App has ${files} files; the limit is ${APP_MAX_FILES}` };
  if (bytes > APP_MAX_BYTES) return { error: `App is ${Math.round(bytes / 1048576)} MB; the limit is 100 MB` };
  return { source: src };
}

// The linked database is reached through the gateway address
function resolveLink(name) {
  if (!name) return null;
  const target = [...sandboxes.values()].find((x) => x.name === String(name) && isActive(x));
  if (!target) return { error: `No running database named "${name}"` };
  if (ENGINES[target.engine].kind !== "database") return { error: `"${name}" is not a database` };
  if (target.status !== "ready") return { error: `"${name}" is still starting` };
  const { url } = ENGINES[target.engine].connect(target);
  return {
    name: target.name,
    url: url.replace(`127.0.0.1:${target.hostPort}`, `${GATEWAY}:${target.hostPort}`)
  };
}

function installApp(overlayDir, source, link) {
  const upper = path.join(overlayDir, "upper");
  fs.cpSync(source, path.join(upper, "app"), {
    recursive: true,
    filter: (src) => !SKIP_NAMES.has(path.basename(src)) && !fs.lstatSync(src).isSymbolicLink()
  });
  fs.mkdirSync(path.join(upper, "etc"), { recursive: true });
  fs.writeFileSync(
    path.join(upper, "etc", "resolv.conf"),
    hostResolvers().map((ns) => `nameserver ${ns}`).join("\n") + "\n"
  );
  fs.mkdirSync(path.join(upper, "kestrel"), { recursive: true });
  fs.writeFileSync(
    path.join(upper, "kestrel", "env"),
    link ? `DATABASE_URL=${link.url}\n` : "",
    { mode: 0o600 }
  );
}

/* ---------- lifecycle ---------- */

function createSandbox(body) {
  const engineName = body.engine ?? "mysql";
  const engine = ENGINES[engineName];
  if (!engine) return { error: `Unknown engine "${engineName}"` };

  const id = String(body.name ?? "").trim().toLowerCase();
  if (!/^[a-z][a-z0-9]{1,15}$/.test(id)) {
    return { error: "Name must be 2 to 16 letters or digits and start with a letter" };
  }
  if ([...sandboxes.values()].some((s) => isActive(s) && s.name === id)) {
    return { error: `A sandbox named "${id}" is already running` };
  }

  let template = null;
  let seed = null;
  if (engine.templates) {
    template = body.template ?? "shop";
    seed = templatePath(engineName, template);
    if (!seed) return { error: `Unknown template "${template}"` };
  }

  const ttl = Math.min(MAX_LIFETIME_MIN, Math.max(5, Number(body.ttlMinutes) || DEFAULT_TTL_MIN));
  let ip;
  try { ip = allocateIp(); } catch (e) { return { error: e.message }; }

  let appSource = null;
  let link = null;
  if (engineName === "flask") {
    const prepared = prepareApp(body);
    if (prepared.error) return { error: prepared.error };
    appSource = prepared.source;
    link = resolveLink(body.link);
    if (link?.error) return { error: link.error };
  }

  let workspace = null;
  if (engine.workspace) {
    workspace = String(body.workspace ?? "").trim();
    if (!path.isAbsolute(workspace)) {
      return { error: "Workspace folder must be an absolute path, such as /home/you/notebooks" };
    }
    if (!fs.existsSync(workspace) || !fs.statSync(workspace).isDirectory()) {
      return { error: `No folder at ${workspace}` };
    }
  }

  const isDb = engine.kind === "database";
  const sid = randomUUID();
  const now = Date.now();
  const overlayDir = path.join(CONTAINERS, sid);
  fs.mkdirSync(path.join(overlayDir, "upper"), { recursive: true });
  if (seed) fs.copyFileSync(seed, path.join(overlayDir, "upper", "seed.sql"));
  if (appSource) {
    try {
      installApp(overlayDir, appSource, link);
    } catch (e) {
      fs.rmSync(overlayDir, { recursive: true, force: true });
      return { error: `Could not copy the app: ${e.message}` };
    }
  }

  const sandbox = {
    id: sid,
    name: id,
    engine: engineName,
    template,
    ttlMinutes: ttl,
    status: "starting",
    stopReason: null,
    error: null,
    ip,
    containerPort: engine.containerPort,
    hostPort: allocatePort(engine.basePort),
    database: isDb ? `${id}_db` : null,
    user: isDb ? id : null,
    password: randomBytes(12).toString("hex"),
    rootPassword: randomBytes(12).toString("hex"),
    pid: null,
    memoryLimitBytes: mb(engine.memoryMb),
    cpuPercent: engine.cpuPercent,
    bandwidthMbit: null,
    net: null,
    netPrev: null,
    overlayDir,
    logPath: path.join(LOGS, `${sid}.log`),
    createdMs: now,
    startedMs: now,
    expiresMs: now + ttl * 60000,
    link: link ? link.name : null,
    stats: null,
    history: [],
    lastSnapshot: null,
    probing: false,
    cleanedUp: false,
    resetRequested: false,
    stopRequestedMs: 0,
    killSent: false
  };
  sandboxes.set(sid, sandbox);

  const args = [
    "start",
    "--engine", engineName,
    "--sandbox", sid,
    "--name", id,
    "--ip", ip,
    "--overlay", overlayDir,
    "--log", sandbox.logPath,
    "--memory-mb", String(engine.memoryMb),
    "--cpu", String(engine.cpuPercent),
    "--pids", String(engine.pids)
  ];
  if (workspace) {
    args.push("--bind", workspace, "--uid", String(process.getuid()), "--gid", String(process.getgid()));
  }
  if (isDb) {
    args.push("--database", sandbox.database, "--user", id,
      "--password", sandbox.password, "--root-password", sandbox.rootPassword);
  }

  try {
    sandbox.pid = Number(priv(args));
  } catch (e) {
    console.error(`[KESTREL] could not start "${id}": ${e.message}`);
    teardown(sandbox);
    return { error: `Could not start: ${e.message}` };
  }
  startProxy(sandbox);
  return sandbox;
}

function teardown(s) {
  if (s.cleanedUp) return;
  s.cleanedUp = true;
  stopProxy(s);
  for (const target of [s.overlayDir, s.logPath]) {
    try {
      priv(["remove", target]);
    } catch (e) {
      console.error(`[KESTREL] cleanup of ${target} failed: ${e.message}`);
    }
  }
  sandboxes.delete(s.id);
}

// Requests a stop. tick() finishes the job once the runtime has exited.
function stopSandbox(s, reason) {
  if (s.status === "stopping") return;
  s.status = "stopping";
  s.stopReason = reason;
  s.stopRequestedMs = Date.now();
  if (s.pid && alive(s.pid)) {
    try {
      priv(["signal", String(s.pid), "TERM"]);
    } catch (e) {
      console.error(`[KESTREL] stop signal failed for "${s.name}": ${e.message}`);
    }
  }
}

function finish(s) {
  const reset = s.resetRequested;
  const { engine, name, template, ttlMinutes } = s;
  teardown(s);
  if (reset) {
    const next = createSandbox({ engine, name, template, ttlMinutes });
    if (next.error) console.error(`[KESTREL] reset of "${name}" failed: ${next.error}`);
  }
}

/* ---------- monitoring ---------- */

function sampleStats(s) {
  const dir = path.join(CGROUP_BASE, `kestrel-${s.pid}`);
  if (!fs.existsSync(dir)) return;

  const takenUs = Number(process.hrtime.bigint() / 1000n);
  const usageMatch = readFile(path.join(dir, "cpu.stat"))?.match(/usage_usec\s+(\d+)/);
  const anonMatch = readFile(path.join(dir, "memory.stat"))?.match(/^anon\s+(\d+)/m);
  const usageUs = usageMatch ? Number(usageMatch[1]) : null;

  let cpuPercent = 0;
  const prev = s.lastSnapshot;
  if (prev && usageUs != null && prev.usageUs != null && takenUs > prev.takenUs) {
    cpuPercent = ((usageUs - prev.usageUs) / (takenUs - prev.takenUs)) * 100;
  }
  s.lastSnapshot = { takenUs, usageUs };

  const anonBytes = anonMatch ? Number(anonMatch[1]) : null;
  s.stats = {
    cpuPercent: round(Math.max(0, cpuPercent)),
    memoryBytes: readNumber(path.join(dir, "memory.current")),
    anonBytes,
    pids: readNumber(path.join(dir, "pids.current"))
  };
  s.history.push({ cpu: s.stats.cpuPercent, anon: anonBytes ?? 0 });
  if (s.history.length > HISTORY_LENGTH) s.history.shift();
}

function sampleNetwork(s) {
  const iface = hostIface(s);
  if (!iface || !fs.existsSync(`/sys/class/net/${iface}`)) return;

  const base = `/sys/class/net/${iface}/statistics`;
  const rx = readNumber(path.join(base, "rx_bytes"));
  const tx = readNumber(path.join(base, "tx_bytes"));
  if (rx == null || tx == null) return;

  const now = Date.now();
  const prev = s.netPrev;
  let down = 0;
  let up = 0;
  if (prev && now > prev.t) {
    const seconds = (now - prev.t) / 1000;
    down = ((rx - prev.rx) * 8) / seconds / 1e6;
    up = ((tx - prev.tx) * 8) / seconds / 1e6;
  }
  s.netPrev = { t: now, rx, tx };
  s.net = { downMbps: round(Math.max(0, down)), upMbps: round(Math.max(0, up)) };
}

function probeTcp(s) {
  if (s.probing) return;
  s.probing = true;
  const sock = net.connect({ host: s.ip, port: s.containerPort, timeout: 1000 });
  const finishProbe = (ok) => {
    sock.destroy();
    s.probing = false;
    if (ok && s.status === "starting") s.status = "ready";
  };
  sock.once("connect", () => finishProbe(true));
  sock.once("timeout", () => finishProbe(false));
  sock.once("error", () => finishProbe(false));
}

function isReady(s) {
  return fs.existsSync(path.join(s.overlayDir, "upper", "kestrel-ready"));
}

function tick() {
  const now = Date.now();
  for (const s of [...sandboxes.values()]) {
    if (s.cleanedUp) continue;

    if (s.status === "stopping") {
      if (!alive(s.pid)) {
        finish(s);
      } else if (!s.killSent && now - s.stopRequestedMs > STOP_TIMEOUT_MS) {
        s.killSent = true;
        try { priv(["signal", String(s.pid), "KILL"]); } catch (e) {
          console.error(`[KESTREL] kill failed for "${s.name}": ${e.message}`);
        }
      }
      continue;
    }

    if (!alive(s.pid)) {
      finish(s);
      continue;
    }
    if (now > s.expiresMs) {
      stopSandbox(s, "expired");
      continue;
    }
    if (s.status === "starting" && now - s.startedMs > READY_TIMEOUT_MS) {
      s.error = "Did not become ready. Check the logs.";
      stopSandbox(s, "start timeout");
      continue;
    }

    sampleStats(s);
    sampleNetwork(s);

    if (s.status === "starting") {
      if (ENGINES[s.engine].ready === "marker") {
        if (isReady(s)) s.status = "ready";
      } else {
        probeTcp(s);
      }
    }
  }
}

/* ---------- limits, bandwidth, right-sizing ---------- */

function applyLimits(s, { memoryBytes, cpuPercent }) {
  const args = ["limits", String(s.pid)];
  if (memoryBytes != null) args.push("--memory-bytes", String(Math.floor(memoryBytes)));
  if (cpuPercent != null) args.push("--cpu", String(Math.round(cpuPercent)));
  priv(args);
  if (memoryBytes != null) s.memoryLimitBytes = Math.floor(memoryBytes);
  if (cpuPercent != null) s.cpuPercent = Math.round(cpuPercent);
}

function applyBandwidth(s, mbit) {
  priv(["bandwidth", String(s.pid), mbit == null ? "none" : String(mbit)]);
  s.bandwidthMbit = mbit;
}

function rightSizeTargets(s) {
  const engine = ENGINES[s.engine];
  if (s.history.length < 5) throw new Error("Wait about 10 seconds of activity, then try again");
  const peakAnon = Math.max(...s.history.map((h) => h.anon));
  const peakCpu = Math.max(...s.history.map((h) => h.cpu));
  return {
    memoryBytes: Math.min(mb(engine.memoryMb), Math.max(mb(engine.memoryMinMb), Math.ceil(peakAnon * HEADROOM))),
    cpuPercent: Math.max(10, Math.ceil(peakCpu * HEADROOM))
  };
}

/* ---------- views ---------- */

function publicView(s) {
  const engine = ENGINES[s.engine];
  const isDb = engine.kind === "database";
  const view = {
    id: s.id,
    name: s.name,
    engine: s.engine,
    label: engine.label,
    kind: engine.kind,
    template: s.template,
    link: s.link ?? null,
    status: s.status,
    stopReason: s.stopReason,
    error: s.error,
    ip: s.ip,
    hostPort: s.hostPort,
    containerPort: s.containerPort,
    url: isDb ? null : `http://localhost:${s.hostPort}`,
    createdAt: new Date(s.createdMs).toISOString(),
    expiresAt: new Date(s.expiresMs).toISOString(),
    maxExpiresAt: new Date(s.createdMs + MAX_LIFETIME_MIN * 60000).toISOString(),
    memoryLimitBytes: s.memoryLimitBytes,
    cpuLimitPercent: s.cpuPercent,
    bandwidthMbit: s.bandwidthMbit,
    net: s.net,
    stats: s.stats,
    history: s.history.map((h) => ({ cpu: h.cpu, memory: h.anon }))
  };
  if (isDb) {
    const connect = engine.connect(s);
    Object.assign(view, {
      database: s.database,
      user: s.user,
      password: s.password,
      connect,
      jdbcUrl: connect.jdbc,
      jdbcBase: connect.jdbcBase
    });
  }
  return view;
}

function withSandbox(req, res, needReady = false) {
  const s = sandboxes.get(req.params.id);
  if (!s || s.cleanedUp) {
    res.status(404).json({ success: false, error: "Sandbox not found" });
    return null;
  }
  if (needReady && s.status !== "ready") {
    res.status(409).json({
      success: false,
      error: s.status === "starting" ? "Still starting. Wait for it to show Ready." : "Sandbox is stopping"
    });
    return null;
  }
  return s;
}

function requireDatabase(s, res) {
  if (ENGINES[s.engine].kind !== "database") {
    res.status(400).json({ success: false, error: "This sandbox is not a database" });
    return false;
  }
  return true;
}

/* ---------- API ---------- */

app.get("/api/health", (req, res) => {
  res.json({
    status: "online",
    helper: fs.existsSync(PRIV),
    bridge: fs.existsSync(`/sys/class/net/${BRIDGE}`)
  });
});

app.get("/api/engines", (req, res) => {
  res.json({
    success: true,
    engines: Object.entries(ENGINES).map(([id, e]) => ({
      id, label: e.label, kind: e.kind, templates: e.templates
    }))
  });
});

app.get("/api/templates", (req, res) => {
  res.json({ success: true, templates: allTemplates() });
});

app.get("/api/capacity", (req, res) => {
  const active = [...sandboxes.values()].filter(isActive);
  const sum = (pick) => active.reduce((total, s) => total + (pick(s) ?? 0), 0);
  res.json({
    success: true,
    host: { cpus: os.cpus().length, memoryBytes: os.totalmem() },
    sandboxes: active.length,
    reserved: { cpuPercent: sum((s) => s.cpuPercent), memoryBytes: sum((s) => s.memoryLimitBytes) },
    used: { cpuPercent: sum((s) => s.stats?.cpuPercent), memoryBytes: sum((s) => s.stats?.anonBytes) }
  });
});

app.get("/api/sandboxes", (req, res) => {
  res.json({ success: true, sandboxes: [...sandboxes.values()].map(publicView) });
});

app.post("/api/sandboxes", (req, res) => {
  const result = createSandbox(req.body ?? {});
  if (result.error) return res.status(400).json({ success: false, error: result.error });
  res.status(201).json({ success: true, sandbox: publicView(result) });
});

app.get("/api/sandboxes/:id/logs", (req, res) => {
  const s = withSandbox(req, res);
  if (!s) return;
  const text = (readFile(s.logPath) ?? "").split("\n").slice(-80).join("\n");
  res.json({ success: true, text });
});

app.post("/api/sandboxes/:id/query", (req, res) => {
  const s = withSandbox(req, res, true);
  if (!s || !requireDatabase(s, res)) return;

  const sql = String(req.body?.sql ?? "").trim();
  if (!sql) return res.status(400).json({ success: false, error: "Empty query" });

  const client = ENGINES[s.engine].client;
  const spec = client.query(s, sql);
  execFile(spec.cmd, spec.args,
    { env: { ...process.env, ...spec.env }, timeout: 15000, maxBuffer: 5 * 1024 * 1024 },
    (error, stdout, stderr) => {
      if (error) {
        return res.status(400).json({ success: false, error: (stderr || error.message).trim() });
      }
      const { columns, rows } = client.parse(stdout);
      res.json({ success: true, columns, rows });
    });
});

app.get("/api/sandboxes/:id/export", (req, res) => {
  const s = withSandbox(req, res, true);
  if (!s || !requireDatabase(s, res)) return;

  const spec = ENGINES[s.engine].client.dump(s);
  execFile(spec.cmd, spec.args,
    { env: { ...process.env, ...spec.env }, timeout: 120000, maxBuffer: 512 * 1024 * 1024 },
    (error, stdout, stderr) => {
      if (error) {
        return res.status(500).json({ success: false, error: (stderr || error.message).trim() });
      }
      res.setHeader("Content-Type", "application/sql");
      res.setHeader("Content-Disposition", `attachment; filename="${s.database}.sql"`);
      res.send(stdout);
    });
});

app.post("/api/sandboxes/:id/extend", (req, res) => {
  const s = withSandbox(req, res);
  if (!s) return;
  const limit = s.createdMs + MAX_LIFETIME_MIN * 60000;
  const next = Math.min(s.expiresMs + EXTEND_MIN * 60000, limit);
  if (next <= s.expiresMs) {
    return res.status(409).json({ success: false, error: `Maximum lifetime of ${MAX_LIFETIME_MIN / 60} hours reached` });
  }
  s.expiresMs = next;
  res.json({ success: true });
});

app.post("/api/sandboxes/:id/right-size", (req, res) => {
  const s = withSandbox(req, res, true);
  if (!s) return;
  const before = { memoryMb: Math.round(s.memoryLimitBytes / mb(1)), cpuPercent: s.cpuPercent };
  try {
    applyLimits(s, rightSizeTargets(s));
  } catch (e) {
    return res.status(400).json({ success: false, error: e.message });
  }
  res.json({
    success: true,
    before,
    after: { memoryMb: Math.round(s.memoryLimitBytes / mb(1)), cpuPercent: s.cpuPercent }
  });
});

// Body: { "mbit": 2 } to cap, { "mbit": null } to remove the cap
app.post("/api/sandboxes/:id/bandwidth", (req, res) => {
  const s = withSandbox(req, res, true);
  if (!s) return;

  const raw = req.body?.mbit ?? null;
  const value = raw === null ? null : Math.round(Number(raw));
  if (value !== null && (!Number.isFinite(value) || value < 1 || value > MAX_MBIT)) {
    return res.status(400).json({ success: false, error: `Bandwidth must be 1 to ${MAX_MBIT} Mbit/s, or null for unlimited` });
  }
  try {
    applyBandwidth(s, value);
  } catch (e) {
    return res.status(500).json({ success: false, error: e.message });
  }
  res.json({ success: true, sandbox: publicView(s) });
});

app.post("/api/sandboxes/:id/reset", (req, res) => {
  const s = withSandbox(req, res);
  if (!s) return;
  s.resetRequested = true;
  stopSandbox(s, "reset");
  res.json({ success: true });
});

app.post("/api/sandboxes/:id/stop", (req, res) => {
  const s = withSandbox(req, res);
  if (!s) return;
  stopSandbox(s, "stopped by user");
  res.json({ success: true });
});

/* ---------- startup ---------- */

function startup() {
  try {
    priv(["setup"]);
  } catch (e) {
    console.error(`[KESTREL] privileged helper unavailable: ${e.message}`);
    console.error("[KESTREL] install it once with: ./scripts/install-priv.sh");
    process.exit(1);
  }
  const killed = priv(["cleanup"]);
  console.log(`[KESTREL] bridge ${BRIDGE} ready; cleared ${killed} leftover processes`);
}

startup();
setInterval(tick, TICK_MS);

// Sandboxes belong to this backend session. Stopping the backend stops them.
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    try { priv(["cleanup"]); } catch {}
    process.exit(0);
  });
}

app.listen(PORT, "127.0.0.1", () => {
  console.log(`KESTREL API: http://127.0.0.1:${PORT} (running as ${os.userInfo().username})`);
});
