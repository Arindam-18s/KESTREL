import express from "express";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import fs from "node:fs";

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
    if (isActive(w)) sampleWorkload(w);
  }
}

function publicWorkload(w) {
  const { lastSnapshot, cleanedUp, ...rest } = w;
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
  const config = profiles[profile];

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