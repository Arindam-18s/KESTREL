import express from "express";
import { spawn, spawnSync, execFile, execFileSync } from "node:child_process";
import { randomUUID, randomBytes } from "node:crypto";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import net from "node:net";

const PORT = 3001;
const ROOT = path.resolve("..");
const RUNTIME = path.join(ROOT, "build/kestrel");
const MYSQL_ROOTFS = path.join(ROOT, "images/mysql/rootfs");
const TEMPLATES = path.join(ROOT, "templates");
const CONTAINERS = path.join(ROOT, "containers");
const LOGS = path.join(ROOT, "logs");
const CGROUP_BASE = "/sys/fs/cgroup";

const BRIDGE = "kbr0";
const SUBNET = "10.200.0";
const GATEWAY = `${SUBNET}.1`;

const FIRST_PORT = 3306;
const CONTAINER_PORT = 3306;
const LIMITS = { memoryMb: 512, memoryMinMb: 192, cpuPercent: 50, pids: 128 };
const DEFAULT_TTL_MIN = 60;
const EXTEND_MIN = 30;
const MAX_LIFETIME_MIN = 240;
const HEADROOM = 1.2;
const HISTORY_LENGTH = 60;
const SAMPLE_MS = 2000;
const READY_TIMEOUT_MS = 180000;
const STOP_TIMEOUT_MS = 10000;

const sandboxes = new Map();

fs.mkdirSync(CONTAINERS, { recursive: true });
fs.mkdirSync(LOGS, { recursive: true });

/* ---------- helpers ---------- */

const round = (n) => Math.round(n * 10) / 10;
const mb = (n) => n * 1024 * 1024;
const isActive = (s) => s.status === "starting" || s.status === "ready";
const cgroupDir = (s) => path.join(CGROUP_BASE, `kestrel-${s.pid}`);
const mysqlEnv = (s) => ({ ...process.env, MYSQL_PWD: s.password });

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
  const check = spawnSync("iptables", ["-t", table, "-C", chain, ...rule]);
  if (check.status !== 0) run("iptables", ["-t", table, "-A", chain, ...rule]);
}

function ensureBridge() {
  if (spawnSync("ip", ["link", "show", BRIDGE]).status !== 0) {
    run("ip", ["link", "add", BRIDGE, "type", "bridge"]);
    run("ip", ["addr", "add", `${GATEWAY}/24`, "dev", BRIDGE]);
    run("ip", ["link", "set", BRIDGE, "up"]);
  }
  fs.writeFileSync("/proc/sys/net/ipv4/ip_forward", "1");
  fs.writeFileSync("/proc/sys/net/ipv4/conf/all/route_localnet", "1");
  ensureRule("nat", "POSTROUTING", ["-s", `${SUBNET}.0/24`, "!", "-o", BRIDGE, "-j", "MASQUERADE"]);
  ensureRule("nat", "POSTROUTING", ["-o", BRIDGE, "-j", "MASQUERADE"]);
  ensureRule("filter", "FORWARD", ["-i", BRIDGE, "-j", "ACCEPT"]);
  ensureRule("filter", "FORWARD", ["-o", BRIDGE, "-j", "ACCEPT"]);
}

/* Each sandbox gets a TCP proxy on 127.0.0.1:<port> that forwards to its
   container. WSL forwards localhost ports to Windows, so Windows apps can use
   the same URL as WSL apps. */
const proxies = new Map();

function startProxy(s) {
  const server = net.createServer((client) => {
    const upstream = net.connect(CONTAINER_PORT, s.ip);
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

/* Remove rules and folders left by a previous backend run */
function cleanupLeftovers() {
  let processes = 0;
  for (const name of fs.readdirSync(CGROUP_BASE)) {
    if (!name.startsWith("kestrel-")) continue;
    const pids = (readFile(path.join(CGROUP_BASE, name, "cgroup.procs")) ?? "").split(/\s+/).filter(Boolean);
    for (const pid of pids) {
      try { process.kill(Number(pid), "SIGKILL"); processes++; } catch {}
    }
  }
  for (const [table, chain] of [["nat", "PREROUTING"], ["nat", "OUTPUT"], ["filter", "FORWARD"]]) {
    const listing = spawnSync("iptables", ["-t", table, "-S", chain]).stdout?.toString() ?? "";
    for (const line of listing.split("\n")) {
      if (!line.startsWith("-A") || !line.includes(`${SUBNET}.`)) continue;
      spawnSync("iptables", ["-t", table, "-D", chain, ...line.split(" ").slice(2)]);
    }
  }
  for (const dir of fs.readdirSync(CONTAINERS)) safeRemove(path.join(CONTAINERS, dir));
  for (const file of fs.readdirSync(LOGS)) safeRemove(path.join(LOGS, file));
  return processes;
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

function allocatePort() {
  const used = new Set([...sandboxes.values()].filter(isActive).map((s) => s.hostPort));
  let port = FIRST_PORT;
  while (used.has(port)) port++;
  return port;
}

function listTemplates() {
  return fs
    .readdirSync(TEMPLATES)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((f) => {
      const name = f.slice(0, -4);
      const firstLine = (readFile(path.join(TEMPLATES, f)) ?? "").split("\n")[0];
      return { name, description: firstLine.startsWith("-- ") ? firstLine.slice(3) : name };
    });
}

function templatePath(name) {
  if (!/^[a-z0-9-]{1,32}$/.test(String(name))) return null;
  const p = path.join(TEMPLATES, `${name}.sql`);
  return fs.existsSync(p) ? p : null;
}

/* ---------- sandbox lifecycle ---------- */

function createSandbox({ name, template, ttlMinutes }) {
  const id = String(name ?? "").trim().toLowerCase();
  if (!/^[a-z][a-z0-9]{1,15}$/.test(id)) {
    return { error: "Name must be 2 to 16 letters or digits and start with a letter" };
  }
  if ([...sandboxes.values()].some((s) => isActive(s) && s.name === id)) {
    return { error: `A sandbox named "${id}" is already running` };
  }
  const seed = templatePath(template);
  if (!seed) return { error: "Unknown template" };

  const ttl = Math.min(MAX_LIFETIME_MIN, Math.max(5, Number(ttlMinutes) || DEFAULT_TTL_MIN));
  let ip;
  try { ip = allocateIp(); } catch (e) { return { error: e.message }; }

  const sid = randomUUID();
  const now = Date.now();
  const overlayDir = path.join(CONTAINERS, sid);
  fs.mkdirSync(path.join(overlayDir, "upper"), { recursive: true });
  fs.copyFileSync(seed, path.join(overlayDir, "upper", "seed.sql"));

  const sandbox = {
    id: sid,
    name: id,
    template,
    ttlMinutes: ttl,
    status: "starting",
    stopReason: null,
    error: null,
    ip,
    hostPort: allocatePort(),
    database: `${id}_db`,
    user: id,
    password: randomBytes(12).toString("hex"),
    rootPassword: randomBytes(12).toString("hex"),
    pid: null,
    memoryLimitBytes: mb(LIMITS.memoryMb),
    cpuPercent: LIMITS.cpuPercent,
    overlayDir,
    logPath: path.join(LOGS, `${sid}.log`),
    createdMs: now,
    startedMs: now,
    expiresMs: now + ttl * 60000,
    stats: null,
    history: [],
    lastSnapshot: null,
    cleanedUp: false,
    resetRequested: false
  };
  sandboxes.set(sid, sandbox);

  const logFd = fs.openSync(sandbox.logPath, "a");
  const args = [
    "run",
    "--memory", `${LIMITS.memoryMb}M`,
    "--cpu", String(LIMITS.cpuPercent),
    "--pids", String(LIMITS.pids),
    "--ip", ip,
    "--rootfs", MYSQL_ROOTFS,
    "--overlay", overlayDir,
    "/bin/sh", "/usr/local/bin/kestrel-sandbox",
    sandbox.database, sandbox.user, sandbox.password, sandbox.rootPassword
  ];
  const child = spawn(RUNTIME, args, { detached: true, stdio: ["ignore", logFd, logFd] });
  fs.closeSync(logFd);
  sandbox.pid = child.pid;

  startProxy(sandbox);

  child.on("error", (err) => {
    console.error(`[KESTREL] Could not start sandbox "${id}":`, err.message);
    teardown(sandbox);
  });

  child.on("exit", (code, signal) => {
    console.log(`[KESTREL] Sandbox "${id}" stopped`, { code, signal, reason: sandbox.stopReason });
    const reset = sandbox.resetRequested;
    teardown(sandbox);
    if (reset) {
      const next = createSandbox({ name: id, template, ttlMinutes: ttl });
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
  // Kill the runtime's process group. A zero or missing PID would signal the backend itself.
  try { process.kill(-s.pid, "SIGTERM"); } catch {}
  const timer = setTimeout(() => {
    try { process.kill(-s.pid, "SIGKILL"); } catch {}
  }, STOP_TIMEOUT_MS);
  timer.unref();
}

/* ---------- monitoring ---------- */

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

// The container writes this marker after the database, user, and template are ready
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
    if (s.status === "starting" && isReady(s)) s.status = "ready";
  }
}

setInterval(tick, SAMPLE_MS);

/* ---------- limits and right-sizing ---------- */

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

function rightSizeTargets(s) {
  if (s.history.length < 5) throw new Error("Wait about 10 seconds of activity, then try again");
  const peakAnon = Math.max(...s.history.map((h) => h.anon));
  const peakCpu = Math.max(...s.history.map((h) => h.cpu));
  return {
    memoryBytes: Math.min(
      mb(LIMITS.memoryMb),
      Math.max(mb(LIMITS.memoryMinMb), Math.ceil(peakAnon * HEADROOM))
    ),
    cpuPercent: Math.max(10, Math.ceil(peakCpu * HEADROOM))
  };
}

/* ---------- views ---------- */

// JDBC URL for Java apps. The login is in the URL, so one line works in any
// project. The two options let Connector/J talk to MySQL 8 without TLS on localhost.
function jdbcUrl(s) {
  return `jdbc:mysql://127.0.0.1:${s.hostPort}/${s.database}?user=${s.user}&password=${s.password}&useSSL=false&allowPublicKeyRetrieval=true`;
}


function publicView(s) {
  return {
    id: s.id,
    name: s.name,
    template: s.template,
    status: s.status,
    stopReason: s.stopReason,
    error: s.error,
    ip: s.ip,
    hostPort: s.hostPort,
    database: s.database,
    user: s.user,
    password: s.password,
    jdbcUrl: jdbcUrl(s),
    jdbcBase: `jdbc:mysql://127.0.0.1:${s.hostPort}/${s.database}?useSSL=false&allowPublicKeyRetrieval=true`,
    createdAt: new Date(s.createdMs).toISOString(),
    expiresAt: new Date(s.expiresMs).toISOString(),
    maxExpiresAt: new Date(s.createdMs + MAX_LIFETIME_MIN * 60000).toISOString(),
    memoryLimitBytes: s.memoryLimitBytes,
    cpuLimitPercent: s.cpuPercent,
    stats: s.stats,
    history: s.history.map((h) => ({ cpu: h.cpu, memory: h.anon }))
  };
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

/* ---------- API ---------- */

const app = express();
app.use(express.json());

app.get("/api/health", (req, res) => {
  res.json({
    status: "online",
    runtime: fs.existsSync(RUNTIME),
    mysqlImage: fs.existsSync(path.join(MYSQL_ROOTFS, "usr/sbin/mysqld")),
    bridge: fs.existsSync(`/sys/class/net/${BRIDGE}`)
  });
});

app.get("/api/templates", (req, res) => {
  res.json({ success: true, templates: listTemplates() });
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
  if (!s) return;

  const sql = String(req.body?.sql ?? "").trim();
  if (!sql) return res.status(400).json({ success: false, error: "Empty query" });

  execFile(
    "mysql",
    ["-h127.0.0.1", "-P", String(s.hostPort), "-u", s.user, "--batch", "--raw", s.database, "-e", sql],
    { env: mysqlEnv(s), timeout: 15000, maxBuffer: 5 * 1024 * 1024 },
    (error, stdout, stderr) => {
      if (error) {
        return res.status(400).json({ success: false, error: (stderr || error.message).trim() });
      }
      const lines = stdout.split("\n").filter((line) => line.length > 0).map((line) => line.split("\t"));
      const [columns = [], ...rows] = lines;
      res.json({ success: true, columns, rows });
    }
  );
});

app.get("/api/sandboxes/:id/export", (req, res) => {
  const s = withSandbox(req, res, true);
  if (!s) return;

  execFile(
    "mysqldump",
    ["-h127.0.0.1", "-P", String(s.hostPort), "-u", s.user, "--single-transaction", "--no-tablespaces", s.database],
    { env: mysqlEnv(s), timeout: 120000, maxBuffer: 512 * 1024 * 1024 },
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
    return res.status(409).json({
      success: false,
      error: `Maximum lifetime of ${MAX_LIFETIME_MIN / 60} hours reached`
    });
  }
  s.expiresMs = next;
  res.json({ success: true });
});

app.post("/api/sandboxes/:id/right-size", (req, res) => {
  const s = withSandbox(req, res, true);
  if (!s) return;

  const before = {
    memoryMb: Math.round(s.memoryLimitBytes / mb(1)),
    cpuPercent: s.cpuPercent
  };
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

/* ---------- connection broker ----------
   Apps ask for a connection when they need one. A recreated or restarted
   sandbox is found by name, so no project config holds a stale password. */
function mysqlUrl(s) {
  return `mysql://${s.user}:${s.password}@127.0.0.1:${s.hostPort}/${s.database}?allowPublicKeyRetrieval=true`;
}

function connectionHandler(format) {
  return (req, res) => {
    const name = req.params.name;
    const s = [...sandboxes.values()].find((x) => x.name === name && isActive(x));
    if (!s) {
      return res.status(404).type("text/plain").send(`no sandbox named "${name}"\n`);
    }
    if (s.status !== "ready") {
      return res.status(503).type("text/plain").send(`${s.status}\n`);
    }
    const value = format === "jdbc" ? jdbcUrl(s) : mysqlUrl(s);
    res.type("text/plain").send(`${value}\n`);
  };
}

app.get("/api/connect/:name/jdbc", connectionHandler("jdbc"));
app.get("/api/connect/:name/url", connectionHandler("url"));

/* ---------- startup ---------- */

try {
  const cleaned = cleanupLeftovers();
  if (cleaned) console.log(`[KESTREL] Stopped ${cleaned} leftover processes from a previous run`);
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
