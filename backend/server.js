import express from "express";
import { spawn, spawnSync, execFile, execFileSync } from "node:child_process";
import { randomUUID, randomBytes } from "node:crypto";
import path from "node:path";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import { ENGINES } from "./engines.js";

const PORT = 3001;
const ROOT = path.resolve("..");
const RUNTIME = path.join(ROOT, "build/kestrel");
const TEMPLATES = path.join(ROOT, "templates");
const CONTAINERS = path.join(ROOT, "containers");
const LOGS = path.join(ROOT, "logs");
const CGROUP_BASE = "/sys/fs/cgroup";

const BRIDGE = "kbr0";
const SUBNET = "10.200.0";
const GATEWAY = `${SUBNET}.1`;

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
const cgroupDir = (s) => path.join(CGROUP_BASE, `kestrel-${s.pid}`);

function readFile(p) {
  try { return fs.readFileSync(p, "utf8").trim(); } catch { return null; }
}

function readNumber(p) {
  const v = readFile(p);
  if (v === null || v === "max") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function run(cmd, args) {
  return execFileSync(cmd, args, { stdio: "pipe" }).toString();
}

function safeRemove(p) {
  try { fs.rmSync(p, { recursive: true, force: true }); } catch (e) {
    console.error(`[KESTREL] could not remove ${p}: ${e.message}`);
  }
}

/* ---------- host network ---------- */

function ensureRule(table, chain, rule) {
  if (spawnSync("iptables", ["-t", table, "-C", chain, ...rule]).status !== 0) {
    run("iptables", ["-t", table, "-A", chain, ...rule]);
  }
}

function ensureBridge() {
  if (spawnSync("ip", ["link", "show", BRIDGE]).status !== 0) {
    run("ip", ["link", "add", BRIDGE, "type", "bridge"]);
    run("ip", ["addr", "add", `${GATEWAY}/24`, "dev", BRIDGE]);
    run("ip", ["link", "set", BRIDGE, "up"]);
  }
  fs.writeFileSync("/proc/sys/net/ipv4/ip_forward", "1");
  ensureRule("nat", "POSTROUTING", ["-s", `${SUBNET}.0/24`, "!", "-o", BRIDGE, "-j", "MASQUERADE"]);
  ensureRule("filter", "FORWARD", ["-i", BRIDGE, "-j", "ACCEPT"]);
  ensureRule("filter", "FORWARD", ["-o", BRIDGE, "-j", "ACCEPT"]);
}

/* Each sandbox answers on 127.0.0.1:<hostPort>. A small TCP proxy forwards to
   the container. WSL forwards localhost ports to Windows, so Windows apps use
   the same address. */
function startProxy(s) {
  const server = net.createServer((client) => {
    const upstream = net.connect(s.containerPort, s.ip);
    const close = () => { client.destroy(); upstream.destroy(); };
    client.on("error", close);
    upstream.on("error", close);
    client.on("close", close);
    upstream.on("close", close);
    client.pipe(upstream);
    upstream.pipe(client);
  });
  server.on("error", (e) => {
    s.error = `Port ${s.hostPort} is not available: ${e.message}`;
  });
  server.listen(s.hostPort, "127.0.0.1");
  proxies.set(s.id, server);
}

function stopProxy(s) {
  const server = proxies.get(s.id);
  if (server) {
    server.close();
    proxies.delete(s.id);
  }
}

/* Remove what a previous backend run left behind */
function cleanupLeftovers() {
  let killed = 0;
  for (const name of fs.readdirSync(CGROUP_BASE)) {
    if (!name.startsWith("kestrel-")) continue;
    const pids = (readFile(path.join(CGROUP_BASE, name, "cgroup.procs")) ?? "").split(/\s+/).filter(Boolean);
    for (const pid of pids) {
      try { process.kill(Number(pid), "SIGKILL"); killed++; } catch {}
    }
  }
  for (const chain of ["PREROUTING", "OUTPUT"]) {
    const listing = spawnSync("iptables", ["-t", "nat", "-S", chain]).stdout?.toString() ?? "";
    for (const line of listing.split("\n")) {
      if (!line.startsWith("-A") || !line.includes(`${SUBNET}.`)) continue;
      spawnSync("iptables", ["-t", "nat", "-D", chain, ...line.split(" ").slice(2)]);
    }
  }
  for (const name of fs.readdirSync("/sys/class/net")) {
    if (/^hv\d+$/.test(name)) spawnSync("ip", ["link", "del", name]);
  }
  for (const dir of fs.readdirSync(CONTAINERS)) safeRemove(path.join(CONTAINERS, dir));
  for (const file of fs.readdirSync(LOGS)) safeRemove(path.join(LOGS, file));
  return killed;
}

/* ---------- allocation and templates ---------- */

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
      return {
        engine: engineName,
        name,
        description: first.startsWith("-- ") ? first.slice(3) : name
      };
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

/* ---------- sandbox lifecycle ---------- */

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

  const sid = randomUUID();
  const now = Date.now();
  const overlayDir = path.join(CONTAINERS, sid);
  fs.mkdirSync(path.join(overlayDir, "upper"), { recursive: true });
  if (seed) fs.copyFileSync(seed, path.join(overlayDir, "upper", "seed.sql"));

  const isDb = engine.kind === "database";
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
    stats: null,
    history: [],
    lastSnapshot: null,
    probing: false,
    cleanedUp: false,
    resetRequested: false
  };
  sandboxes.set(sid, sandbox);

  const logFd = fs.openSync(sandbox.logPath, "a");
  const args = [
    "run",
    "--memory", `${engine.memoryMb}M`,
    "--cpu", String(engine.cpuPercent),
    "--pids", String(engine.pids),
    "--ip", ip,
    "--rootfs", path.join(ROOT, engine.rootfs),
    "--overlay", overlayDir,
    ...engine.command(sandbox)
  ];
  const child = spawn(RUNTIME, args, { detached: true, stdio: ["ignore", logFd, logFd] });
  fs.closeSync(logFd);
  sandbox.pid = child.pid;

  startProxy(sandbox);

  child.on("error", (err) => {
    console.error(`[KESTREL] Could not start "${id}":`, err.message);
    teardown(sandbox);
  });

  child.on("exit", (code, signal) => {
    console.log(`[KESTREL] Sandbox "${id}" stopped`, { code, signal, reason: sandbox.stopReason });
    const reset = sandbox.resetRequested;
    teardown(sandbox);
    if (reset) {
      const next = createSandbox({
        engine: engineName, name: id, template: sandbox.template, ttlMinutes: ttl
      });
      if (next.error) console.error(`[KESTREL] Reset of "${id}" failed: ${next.error}`);
    }
  });

  return sandbox;
}

function teardown(s) {
  if (s.cleanedUp) return;
  s.cleanedUp = true;
  stopProxy(s);
  safeRemove(s.overlayDir);
  safeRemove(s.logPath);
  sandboxes.delete(s.id);
}

function stopSandbox(s, reason) {
  if (s.status === "stopping") return;
  s.status = "stopping";
  s.stopReason = reason;
  if (!s.pid) {
    teardown(s);
    return;
  }
  // Signal the runtime's process group. The runtime forwards the kill to the container.
  try { process.kill(-s.pid, "SIGTERM"); } catch {}
  const timer = setTimeout(() => {
    try { process.kill(-s.pid, "SIGKILL"); } catch {}
  }, STOP_TIMEOUT_MS);
  timer.unref();
}

/* ---------- monitoring ---------- */

// The container's init process is the first PID in its cgroup
function containerPid(s) {
  const first = (readFile(path.join(cgroupDir(s), "cgroup.procs")) ?? "").split(/\s+/)[0];
  const n = Number(first);
  return Number.isFinite(n) && n > 0 ? n : null;
}

// The runtime names the host end of the veth pair hv<container PID>
function hostIface(s) {
  const pid = containerPid(s);
  return pid ? `hv${pid}` : null;
}

function sampleStats(s) {
  const dir = cgroupDir(s);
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

  // Host-side rx is data the container sent (download). Host-side tx is data sent to it.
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

// For services: ready when the port accepts a connection
function probeTcp(s) {
  if (s.probing) return;
  s.probing = true;
  const sock = net.connect({ host: s.ip, port: s.containerPort, timeout: 1000 });
  const finish = (ok) => {
    sock.destroy();
    s.probing = false;
    if (ok && s.status === "starting") s.status = "ready";
  };
  sock.once("connect", () => finish(true));
  sock.once("timeout", () => finish(false));
  sock.once("error", () => finish(false));
}

// For databases: the bootstrap writes this marker after the template loads
function isReady(s) {
  return fs.existsSync(path.join(s.overlayDir, "upper", "kestrel-ready"));
}

function tick() {
  const now = Date.now();
  for (const s of [...sandboxes.values()]) {
    if (s.cleanedUp || s.status === "stopping") continue;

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

setInterval(tick, TICK_MS);

/* ---------- limits, bandwidth, right-sizing ---------- */

function applyLimits(s, { memoryBytes, cpuPercent }) {
  const dir = cgroupDir(s);
  if (!fs.existsSync(dir)) throw new Error("Sandbox cgroup not found");
  if (memoryBytes != null) {
    fs.writeFileSync(path.join(dir, "memory.max"), String(Math.floor(memoryBytes)));
    s.memoryLimitBytes = Math.floor(memoryBytes);
  }
  if (cpuPercent != null) {
    fs.writeFileSync(path.join(dir, "cpu.max"), `${Math.round(cpuPercent * 1000)} 100000`);
    s.cpuPercent = cpuPercent;
  }
}

// Shape both directions with tbf. It queues packets and sends them at the set
// rate instead of dropping them, so TCP slows down smoothly.
//   download (container to host): egress of eth0 inside the container
//   upload   (host to container): egress of the host end of the veth
function applyBandwidth(s, mbit) {
  const iface = hostIface(s);
  const pid = containerPid(s);
  if (!iface || !pid || !fs.existsSync(`/sys/class/net/${iface}`)) {
    throw new Error("Sandbox network is not ready yet");
  }

  if (mbit == null) {
    try { run("tc", ["qdisc", "del", "dev", iface, "root"]); } catch {}
    try {
      run("nsenter", ["-t", String(pid), "-n", "tc", "qdisc", "del", "dev", "eth0", "root"]);
    } catch {}
  } else {
    const rate = `${mbit}mbit`;
    const burst = `${Math.max(32, mbit * 8)}kbit`;
    run("tc", ["qdisc", "replace", "dev", iface, "root", "tbf", "rate", rate, "burst", burst, "latency", "200ms"]);
    run("nsenter", [
      "-t", String(pid), "-n",
      "tc", "qdisc", "replace", "dev", "eth0", "root", "tbf",
      "rate", rate, "burst", burst, "latency", "200ms"
    ]);
  }
  s.bandwidthMbit = mbit;
}

function rightSizeTargets(s) {
  const engine = ENGINES[s.engine];
  if (s.history.length < 5) throw new Error("Wait about 10 seconds of activity, then try again");
  const peakAnon = Math.max(...s.history.map((h) => h.anon));
  const peakCpu = Math.max(...s.history.map((h) => h.cpu));
  return {
    memoryBytes: Math.min(
      mb(engine.memoryMb),
      Math.max(mb(engine.memoryMinMb), Math.ceil(peakAnon * HEADROOM))
    ),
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

function listTemplatesForApi() {
  return allTemplates();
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
    runtime: fs.existsSync(RUNTIME),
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
  res.json({ success: true, templates: listTemplatesForApi() });
});

app.get("/api/capacity", (req, res) => {
  const active = [...sandboxes.values()].filter(isActive);
  const sum = (pick) => active.reduce((total, s) => total + (pick(s) ?? 0), 0);
  res.json({
    success: true,
    host: { cpus: os.cpus().length, memoryBytes: os.totalmem() },
    sandboxes: active.length,
    reserved: {
      cpuPercent: sum((s) => s.cpuPercent),
      memoryBytes: sum((s) => s.memoryLimitBytes)
    },
    used: {
      cpuPercent: sum((s) => s.stats?.cpuPercent),
      memoryBytes: sum((s) => s.stats?.anonBytes)
    }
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
  execFile(
    spec.cmd,
    spec.args,
    { env: { ...process.env, ...spec.env }, timeout: 15000, maxBuffer: 5 * 1024 * 1024 },
    (error, stdout, stderr) => {
      if (error) {
        return res.status(400).json({ success: false, error: (stderr || error.message).trim() });
      }
      const { columns, rows } = client.parse(stdout);
      res.json({ success: true, columns, rows });
    }
  );
});

app.get("/api/sandboxes/:id/export", (req, res) => {
  const s = withSandbox(req, res, true);
  if (!s || !requireDatabase(s, res)) return;

  const spec = ENGINES[s.engine].client.dump(s);
  execFile(
    spec.cmd,
    spec.args,
    { env: { ...process.env, ...spec.env }, timeout: 120000, maxBuffer: 512 * 1024 * 1024 },
    (error, stdout, stderr) => {
      if (error) {
        return res.status(500).json({ success: false, error: (stderr || error.message).trim() });
      }
      res.setHeader("Content-Type", "application/sql");
      res.setHeader("Content-Disposition", `attachment; filename="${s.database}.sql"`);
      res.send(stdout);
    }
  );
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
  const value = raw === null ? null : Number(raw);
  if (value !== null && (!Number.isFinite(value) || value < 1 || value > MAX_MBIT)) {
    return res.status(400).json({
      success: false,
      error: `Bandwidth must be 1 to ${MAX_MBIT} Mbit/s, or null for unlimited`
    });
  }
  try {
    applyBandwidth(s, value === null ? null : Math.round(value));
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

try {
  const killed = cleanupLeftovers();
  if (killed) console.log(`[KESTREL] Stopped ${killed} leftover processes from a previous run`);
} catch (e) {
  console.error("[KESTREL] Leftover cleanup failed:", e.message);
}

try {
  ensureBridge();
  console.log(`[KESTREL] Bridge ${BRIDGE} ready on ${GATEWAY}/24`);
} catch (e) {
  console.error("[KESTREL] Network setup failed:", e.message);
}

app.listen(PORT, "127.0.0.1", () => {
  console.log(`KESTREL API: http://127.0.0.1:${PORT}`);
});
