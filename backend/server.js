import express from "express";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { randomUUID, randomBytes } from "node:crypto";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";

const app = express();
const PORT = 3001;

app.use(express.json());

const ROOT = path.resolve("..");
const RUNTIME = path.join(ROOT, "build/kestrel");
const ROOTFS = path.join(ROOT, "rootfs");
const CONTAINERS = path.join(ROOT, "containers");
const CGROUP_BASE = "/sys/fs/cgroup";
const HISTORY_LENGTH = 60;
const HEADROOM = 1.2;
const MIN_MEMORY = 8 * 1024 * 1024;
const MIN_CPU = 5;

const BRIDGE = "kbr0";
const SUBNET = "10.200.0";
const GATEWAY = `${SUBNET}.1`;

fs.mkdirSync(CONTAINERS, { recursive: true });

const workloads = new Map();

const profiles = {
  "demo-worker": {
    memory: "128M",
    cpu: 50,
    pids: 32,
    command: ["/bin/sleep", "3600"]
  },

  "light-worker": {
    memory: "64M",
    cpu: 25,
    pids: 16,
    command: ["/bin/sleep", "3600"]
  },

  "web-server": {
    memory: "128M",
    cpu: 50,
    pids: 32,
    port: 8080,
    hostPort: 8080,
    command: ["/bin/busybox", "httpd", "-f", "-p", "8080", "-h", "/www"]
  },

  "python-app": {
    memory: "128M",
    cpu: 50,
    pids: 32,
    port: 8000,
    hostPort: 8000,
    rootfs: path.join(ROOT, "images/python/rootfs"),
    command: ["/usr/local/bin/python3", "-m", "http.server", "8000", "--directory", "/www"]
  },

  "node-app": {
    memory: "256M",
    cpu: 50,
    pids: 32,
    port: 3000,
    hostPort: 3000,
    rootfs: path.join(ROOT, "images/node/rootfs"),
    command: ["/usr/local/bin/node", "-e", "require('http').createServer((q,s)=>s.end('Hello from KESTREL Node')).listen(3000,'0.0.0.0')"]
  },

  "cpu-burner": {
    memory: "64M",
    cpu: 50,
    pids: 8,
    command: ["/bin/sh", "-c", "while true; do :; done"]
  }
};

/* ---------- shell helpers ---------- */

function run(cmd, args) {
  return execFileSync(cmd, args, { stdio: "pipe" }).toString();
}

function ensureRule(table, chain, rule) {
  try {
    run("iptables", ["-t", table, "-C", chain, ...rule]);
  } catch {
    run("iptables", ["-t", table, "-A", chain, ...rule]);
  }
}

/* One-time host setup: bridge, forwarding, and NAT for outbound traffic */
function ensureBridge() {
  const exists = spawnSync("ip", ["link", "show", BRIDGE]).status === 0;
  if (!exists) {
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

/* Map a host port to a container IP and port */
function setPublish(workload, add) {
  const to = `${workload.ip}:${workload.containerPort}`;
  const rules = [
    ["nat", "PREROUTING", ["-p", "tcp", "--dport", String(workload.hostPort), "-j", "DNAT", "--to-destination", to]],
    ["nat", "OUTPUT", ["-p", "tcp", "-d", "127.0.0.1", "--dport", String(workload.hostPort), "-j", "DNAT", "--to-destination", to]],
    ["filter", "FORWARD", ["-p", "tcp", "-d", workload.ip, "--dport", String(workload.containerPort), "-j", "ACCEPT"]]
  ];

  for (const [table, chain, rule] of rules) {
    if (add) {
      ensureRule(table, chain, rule);
    } else {
      try {
        run("iptables", ["-t", table, "-D", chain, ...rule]);
      } catch {
        // Rule already gone
      }
    }
  }
}

/* ---------- allocation ---------- */

const isActive = (w) => w.status === "running" || w.status === "stopping";

function allocateIp() {
  const used = new Set([...workloads.values()].filter(isActive).map((w) => w.ip));
  for (let i = 2; i <= 254; i++) {
    const ip = `${SUBNET}.${i}`;
    if (!used.has(ip)) return ip;
  }
  throw new Error("No free container IP addresses");
}

function allocateHostPort(base) {
  const used = new Set([...workloads.values()].filter(isActive).map((w) => w.hostPort));
  let port = base;
  while (used.has(port)) port++;
  return port;
}

/* ---------- cleanup ---------- */

function removeContainerDir(dir) {
  const merged = path.join(dir, "merged");
  const mounted = fs
    .readFileSync("/proc/mounts", "utf8")
    .split("\n")
    .some((line) => line.split(" ")[1] === merged);

  if (mounted) {
    try {
      run("umount", ["-l", merged]);
    } catch {
      // Still try to remove the folder below
    }
  }
  fs.rmSync(dir, { recursive: true, force: true });
}

function teardown(workload) {
  if (workload.cleanedUp) return;
  workload.cleanedUp = true;

  try {
    if (workload.hostPort) setPublish(workload, false);
  } catch (error) {
    console.error("[KESTREL] Port cleanup failed:", error.message);
  }

  try {
    if (workload.overlayDir) removeContainerDir(workload.overlayDir);
  } catch (error) {
    console.error("[KESTREL] Folder cleanup failed:", error.message);
  }
}

/* ---------- cgroup helpers ---------- */

function cgroupDir(workload) {
  return path.join(CGROUP_BASE, `kestrel-${workload.pid}`);
}

function readCgroupFile(filePath) {
  try {
    return fs.readFileSync(filePath, "utf8").trim();
  } catch {
    return null;
  }
}

function readNumber(filePath) {
  const value = readCgroupFile(filePath);
  if (value === null || value === "max") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function writeCgroupFile(filePath, value) {
  fs.writeFileSync(filePath, String(value));
}

function readCgroupSnapshot(dir) {
  if (!fs.existsSync(dir)) return null;

  const cpuStat = readCgroupFile(path.join(dir, "cpu.stat")) ?? "";
  const usageMatch = cpuStat.match(/usage_usec\s+(\d+)/);

  const cpuMax = readCgroupFile(path.join(dir, "cpu.max")) ?? "max 100000";
  const [quota, period] = cpuMax.split(/\s+/);
  const cpuLimitPercent =
    quota === "max" ? null : (Number(quota) / Number(period)) * 100;

  return {
    takenAtUs: Number(process.hrtime.bigint() / 1000n),
    cpuUsageUs: usageMatch ? Number(usageMatch[1]) : null,
    cpuLimitPercent,
    memoryBytes: readNumber(path.join(dir, "memory.current")),
    memoryLimitBytes: readNumber(path.join(dir, "memory.max")),
    pids: readNumber(path.join(dir, "pids.current")),
    pidsLimit: readNumber(path.join(dir, "pids.max"))
  };
}

const round = (n) => Math.round(n * 10) / 10;

function sampleWorkload(workload) {
  const snap = readCgroupSnapshot(cgroupDir(workload));
  if (!snap) return;

  let cpuPercent = 0;
  const prev = workload.lastSnapshot;
  if (prev && snap.cpuUsageUs != null && prev.cpuUsageUs != null) {
    const elapsedUs = snap.takenAtUs - prev.takenAtUs;
    if (elapsedUs > 0) {
      cpuPercent = ((snap.cpuUsageUs - prev.cpuUsageUs) / elapsedUs) * 100;
    }
  }
  workload.lastSnapshot = snap;

  const stats = {
    timestamp: new Date().toISOString(),
    cpuPercent: round(cpuPercent),
    cpuLimitPercent: snap.cpuLimitPercent,
    memoryBytes: snap.memoryBytes,
    memoryLimitBytes: snap.memoryLimitBytes,
    pids: snap.pids,
    pidsLimit: snap.pidsLimit
  };

  workload.stats = stats;
  workload.history.push({
    t: stats.timestamp,
    cpu: stats.cpuPercent,
    memory: stats.memoryBytes
  });
  if (workload.history.length > HISTORY_LENGTH) {
    workload.history.shift();
  }
}

function refreshWorkloads() {
  for (const w of workloads.values()) {
    if (isActive(w)) {
      sampleWorkload(w);
      sampleNetwork(w);
    }
  }
}

function publicWorkload(w) {
  const { lastSnapshot, cleanedUp, netPrev, ...rest } = w;
  return rest;
}

/* ---------- limits ---------- */

function applyLimits(workload, { memoryBytes, cpuPercent }) {
  const dir = cgroupDir(workload);
  if (!fs.existsSync(dir)) {
    throw new Error("Container cgroup not found");
  }

  if (memoryBytes != null) {
    writeCgroupFile(path.join(dir, "memory.high"), Math.floor(memoryBytes * 0.9));
    writeCgroupFile(path.join(dir, "memory.max"), Math.floor(memoryBytes));
    workload.memory = formatMemory(memoryBytes);
  }

  if (cpuPercent != null) {
    const quota = Math.round(cpuPercent * 1000);
    writeCgroupFile(path.join(dir, "cpu.max"), `${quota} 100000`);
    workload.cpu = cpuPercent;
  }
}

function formatMemory(bytes) {
  if (bytes >= 1024 ** 3) return `${Math.round(bytes / 1024 ** 3)}G`;
  return `${Math.round(bytes / 1024 ** 2)}M`;
}

function computeRightSize(workload) {
  const h = workload.history;
  if (h.length < 5) {
    throw new Error("Not enough samples yet. Wait a few seconds and try again.");
  }

  const peakCpu = Math.max(...h.map((x) => x.cpu));
  const peakMemory = Math.max(...h.map((x) => x.memory ?? 0));

  return {
    memoryBytes: Math.max(MIN_MEMORY, Math.ceil(peakMemory * HEADROOM)),
    cpuPercent: Math.max(MIN_CPU, Math.ceil(peakCpu * HEADROOM))
  };
}

function parseMemoryString(value) {
  const match = String(value).trim().match(/^(\d+)\s*([KMG]?)$/i);
  if (!match) return null;
  const n = Number(match[1]);
  const unit = match[2].toUpperCase();
  const multiplier =
    unit === "G" ? 1024 ** 3 : unit === "M" ? 1024 ** 2 : unit === "K" ? 1024 : 1;
  const bytes = n * multiplier;
  return bytes >= MIN_MEMORY ? bytes : null;
}

/* ---------- MySQL sandboxes ---------- */

// Each sandbox gets its own database, its own account (which can only use
// that database), and its own random passwords. The name is validated
// because it becomes part of SQL.
function buildMysqlSandbox(name) {
  const id = String(name ?? "").trim().toLowerCase();
  if (!/^[a-z][a-z0-9]{1,15}$/.test(id)) {
    return { error: "Sandbox name: 2 to 16 letters or digits, starting with a letter" };
  }

  const database = `${id}_db`;
  const password = randomBytes(12).toString("hex");
  const rootPassword = randomBytes(12).toString("hex");

  return {
    memory: "512M",
    cpu: 50,
    pids: 128,
    port: 3306,
    hostPort: 3306,
    rootfs: path.join(ROOT, "images/mysql/rootfs"),
    command: [
      "/bin/sh", "/usr/local/bin/kestrel-sandbox",
      database, id, password, rootPassword
    ],
    sandbox: { database, user: id, password, rootPassword }
  };
}

/* ---------- API ---------- */

app.get("/api/health", (req, res) => {
  res.json({
    status: "online",
    runtime: fs.existsSync(RUNTIME),
    rootfs: fs.existsSync(ROOTFS),
    cgroupsV2: fs.existsSync("/sys/fs/cgroup/cgroup.controllers"),
    bridge: fs.existsSync(`/sys/class/net/${BRIDGE}`)
  });
});

app.get("/api/workloads", (req, res) => {
  refreshWorkloads();
  res.json({
    success: true,
    workloads: [...workloads.values()].map(publicWorkload)
  });
});

app.get("/api/workloads/:id/stats", (req, res) => {
  const workload = workloads.get(req.params.id);
  if (!workload) {
    return res.status(404).json({ success: false, error: "Workload not found" });
  }
  if (isActive(workload)) sampleWorkload(workload);

  res.json({
    success: true,
    id: workload.id,
    status: workload.status,
    stats: workload.stats,
    history: workload.history
  });
});

app.post("/api/workloads", (req, res) => {
  const { profile, name } = req.body;
  const config =
    profile === "mysql-sandbox" ? buildMysqlSandbox(name) : profiles[profile];
  if (config && config.error) {
    return res.status(400).json({ success: false, error: config.error });
  }

  if (!config) {
    return res.status(400).json({ success: false, error: "Unknown workload profile" });
  }

  const id = randomUUID();

  let ip;
  try {
    ip = allocateIp();
  } catch (error) {
    return res.status(503).json({ success: false, error: error.message });
  }

  const hostPort = config.hostPort ? allocateHostPort(config.hostPort) : null;
  const overlayDir = config.rootfs ? path.join(CONTAINERS, id) : null;
  if (overlayDir) fs.mkdirSync(overlayDir, { recursive: true });

  const args = [
    "run",
    "--memory", config.memory,
    "--cpu", String(config.cpu),
    "--pids", String(config.pids),
    "--ip", ip,
    ...(config.rootfs ? ["--rootfs", config.rootfs, "--overlay", overlayDir] : []),
    ...config.command
  ];

  const workload = {
    id,
    name: name || profile,
    profile,
    pid: null,
    status: "running",
    memory: config.memory,
    cpu: config.cpu,
    pids: config.pids,
    ip,
    containerPort: config.port ?? null,
    hostPort,
    url: hostPort ? `http://localhost:${hostPort}` : null,
    overlayDir,
    sandbox: config.sandbox ?? null,
    createdAt: new Date().toISOString(),
    stats: null,
    history: [],
    lastSnapshot: null,
    cleanedUp: false
  };

  workloads.set(id, workload);

  const processHandle = spawn(RUNTIME, args, {
    detached: true,
    stdio: "inherit"
  });
  workload.pid = processHandle.pid;

  if (hostPort) {
    try {
      setPublish(workload, true);
    } catch (error) {
      workload.error = `Port mapping failed: ${error.message}`;
    }
  }

  processHandle.on("error", (error) => {
    workload.status = "failed";
    workload.error = error.message;
    teardown(workload);
  });

  processHandle.on("exit", (code, signal) => {
    workload.status = "stopped";
    workload.exitCode = code;
    workload.signal = signal;
    teardown(workload);

    console.log(`[KESTREL] Workload "${workload.name}" exited`, {
      pid: workload.pid,
      ip: workload.ip,
      code,
      signal
    });
  });

  res.status(201).json({
    success: true,
    workload: publicWorkload(workload)
  });
});

app.patch("/api/workloads/:id/limits", (req, res) => {
  const workload = workloads.get(req.params.id);
  if (!workload) {
    return res.status(404).json({ success: false, error: "Workload not found" });
  }
  if (workload.status !== "running") {
    return res.status(409).json({ success: false, error: "Workload is not running" });
  }

  const { memory, cpu } = req.body;
  const update = {};

  try {
    if (memory != null) {
      const bytes = parseMemoryString(memory);
      if (!bytes) {
        return res.status(400).json({ success: false, error: "Invalid memory value, e.g. 96M" });
      }
      update.memoryBytes = bytes;
    }

    if (cpu != null) {
      const percent = Number(cpu);
      if (!Number.isFinite(percent) || percent < 1 || percent > 1000) {
        return res.status(400).json({ success: false, error: "CPU must be between 1 and 1000" });
      }
      update.cpuPercent = percent;
    }

    applyLimits(workload, update);
    res.json({ success: true, workload: publicWorkload(workload) });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

app.post("/api/workloads/:id/right-size", (req, res) => {
  const workload = workloads.get(req.params.id);
  if (!workload) {
    return res.status(404).json({ success: false, error: "Workload not found" });
  }
  if (workload.status !== "running") {
    return res.status(409).json({ success: false, error: "Workload is not running" });
  }

  const before = { memory: workload.memory, cpu: workload.cpu };

  try {
    const suggested = computeRightSize(workload);
    applyLimits(workload, suggested);

    res.json({
      success: true,
      before,
      after: { memory: workload.memory, cpu: workload.cpu },
      workload: publicWorkload(workload)
    });
  } catch (error) {
    res.status(400).json({ success: false, error: error.message });
  }
});

app.post("/api/workloads/:id/stop", (req, res) => {
  const workload = workloads.get(req.params.id);

  if (!workload) {
    return res.status(404).json({ success: false, error: "Workload not found" });
  }

  if (workload.status !== "running") {
    return res.json({ success: true, workload: publicWorkload(workload) });
  }

  try {
    process.kill(-workload.pid, "SIGTERM");
    workload.status = "stopping";
    res.json({ success: true, workload: publicWorkload(workload) });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

/* ---------- network: bandwidth and live throughput ---------- */

function containerPid(workload) {
  const procs = readCgroupFile(path.join(cgroupDir(workload), "cgroup.procs"));
  if (!procs) return null;
  const first = Number(procs.split(/\s+/)[0]);
  return Number.isFinite(first) && first > 0 ? first : null;
}

function hostVethName(workload) {
  const p = containerPid(workload);
  return p ? `hv${p}` : null;
}

function ifaceExists(iface) {
  return fs.existsSync(`/sys/class/net/${iface}`);
}

function readIfaceBytes(iface) {
  const base = `/sys/class/net/${iface}/statistics`;
  const rx = readNumber(path.join(base, "rx_bytes"));
  const tx = readNumber(path.join(base, "tx_bytes"));
  return rx == null || tx == null ? null : { rx, tx };
}

function clearBandwidth(iface) {
  for (const args of [
    ["qdisc", "del", "dev", iface, "root"],
    ["qdisc", "del", "dev", iface, "ingress"]
  ]) {
    try {
      run("tc", args);
    } catch {
      /* nothing to remove */
    }
  }
}

// Shape both directions with tbf. tbf queues packets and sends them at the
// set rate; it never drops them, so TCP slows down smoothly instead of collapsing.
//   host -> container: egress of the host veth
//   container -> host: egress of eth0 inside the container's network namespace
function applyBandwidth(workload, mbit) {
  const iface = hostVethName(workload);
  const pid = containerPid(workload);
  if (!iface || !ifaceExists(iface) || !pid) {
    throw new Error("Container network interface not found");
  }

  clearBandwidth(iface);
  try {
    run("nsenter", ["-t", String(pid), "-n", "tc", "qdisc", "del", "dev", "eth0", "root"]);
  } catch {
    /* no shaping to remove */
  }

  if (mbit != null) {
    const rate = `${mbit}mbit`;
    const burst = `${Math.max(16, mbit * 4)}kbit`;

    run("tc", [
      "qdisc", "add", "dev", iface, "root", "tbf",
      "rate", rate, "burst", burst, "latency", "200ms"
    ]);

    run("nsenter", [
      "-t", String(pid), "-n",
      "tc", "qdisc", "add", "dev", "eth0", "root", "tbf",
      "rate", rate, "burst", burst, "latency", "200ms"
    ]);
  }

  workload.bandwidthMbit = mbit;
}

function sampleNetwork(workload) {
  const iface = hostVethName(workload);
  if (!iface || !ifaceExists(iface)) return;

  const bytes = readIfaceBytes(iface);
  if (!bytes) return;

  const now = Date.now();
  const prev = workload.netPrev;
  let downMbps = 0;
  let upMbps = 0;

  if (prev && now > prev.t) {
    const seconds = (now - prev.t) / 1000;
    downMbps = ((bytes.rx - prev.rx) * 8) / seconds / 1e6;
    upMbps = ((bytes.tx - prev.tx) * 8) / seconds / 1e6;
  }

  workload.netPrev = { t: now, tx: bytes.tx, rx: bytes.rx };
  workload.net = {
    iface,
    downMbps: round(Math.max(0, downMbps)),
    upMbps: round(Math.max(0, upMbps))
  };
}

function hostCapacity() {
  const meminfo = readCgroupFile("/proc/meminfo") ?? "";
  const match = meminfo.match(/MemTotal:\s+(\d+)\s+kB/);
  return {
    cpus: os.cpus().length,
    memoryBytes: match ? Number(match[1]) * 1024 : null
  };
}

app.get("/api/capacity", (req, res) => {
  refreshWorkloads();
  const active = [...workloads.values()].filter(isActive);
  const sum = (pick) => active.reduce((total, w) => total + (pick(w) ?? 0), 0);

  res.json({
    success: true,
    host: hostCapacity(),
    containers: active.length,
    reserved: {
      cpuPercent: sum((w) => w.cpu),
      memoryBytes: sum((w) => w.stats?.memoryLimitBytes)
    },
    used: {
      cpuPercent: sum((w) => w.stats?.cpuPercent),
      memoryBytes: sum((w) => w.stats?.memoryBytes)
    }
  });
});

// Body: { "mbit": 5 } to cap, { "mbit": null } to remove the cap
app.patch("/api/workloads/:id/bandwidth", (req, res) => {
  const workload = workloads.get(req.params.id);
  if (!workload) {
    return res.status(404).json({ success: false, error: "Workload not found" });
  }
  if (workload.status !== "running") {
    return res.status(409).json({ success: false, error: "Workload is not running" });
  }

  const raw = (req.body ?? {}).mbit ?? null;
  const mbit = raw === null ? null : Number(raw);
  if (mbit !== null && (!Number.isFinite(mbit) || mbit < 1 || mbit > 1000)) {
    return res.status(400).json({
      success: false,
      error: "Bandwidth must be 1 to 1000 Mbit/s, or null for unlimited"
    });
  }

  try {
    applyBandwidth(workload, mbit);
    res.json({ success: true, workload: publicWorkload(workload) });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

/* ---------- startup ---------- */

try {
  ensureBridge();
  console.log(`[KESTREL] Bridge ${BRIDGE} ready on ${GATEWAY}/24`);
} catch (error) {
  console.error("[KESTREL] Network setup failed:", error.message);
}

app.listen(PORT, "127.0.0.1", () => {
  console.log(`KESTREL API: http://127.0.0.1:${PORT}`);
});