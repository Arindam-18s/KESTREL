import express from "express";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import fs from "node:fs";

const app = express();
const PORT = 3001;

app.use(express.json());

const ROOT = path.resolve("..");
const RUNTIME = path.join(ROOT, "build/kestrel");
const ROOTFS = path.join(ROOT, "rootfs");
const CGROUP_BASE = "/sys/fs/cgroup";
const CONTAINERS = path.join(ROOT, "containers");
fs.mkdirSync(CONTAINERS, { recursive: true });
const HISTORY_LENGTH = 60;
const HEADROOM = 1.2;          // 20% above measured peak
const MIN_MEMORY = 8 * 1024 * 1024;  // never go below 8 MB
const MIN_CPU = 5;             // never go below 5%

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
    network: "host",
    port: 8080,
    command: ["/bin/busybox", "httpd", "-f", "-p", "8080", "-h", "/www"]
  },

  "python-app": {
    memory: "128M",
    cpu: 50,
    pids: 32,
    network: "host",
    port: 8000,
    rootfs: path.join(ROOT, "images/python/rootfs"),
    command: ["/usr/local/bin/python3", "-m", "http.server", "8000", "--directory", "/www"]
  },

  "node-app": {
    memory: "256M",
    cpu: 50,
    pids: 32,
    network: "host",
    port: 3000,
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
    if (w.status === "running" || w.status === "stopping") {
      sampleWorkload(w);
    }
  }
}

function publicWorkload(w) {
  const { lastSnapshot, ...rest } = w;
  return rest;
}

/* ---------- limit changes ---------- */

// Applies new limits to a live container. Memory is lowered in two steps:
// memory.high first (the kernel slows and reclaims), then memory.max.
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

// Looks at recent usage and returns the smallest limits that still leave headroom.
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

/* ---------- API ---------- */

app.get("/api/health", (req, res) => {
  res.json({
    status: "online",
    runtime: fs.existsSync(RUNTIME),
    rootfs: fs.existsSync(ROOTFS),
    cgroupsV2: fs.existsSync("/sys/fs/cgroup/cgroup.controllers")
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
  if (workload.status === "running" || workload.status === "stopping") {
    sampleWorkload(workload);
  }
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
    return res.status(400).json({
      success: false,
      error: "Unknown workload profile"
    });
  }

  const id = randomUUID();
  const overlayDir = path.join(CONTAINERS, id);
  fs.mkdirSync(overlayDir, { recursive: true });

  const args = [
    "run",
    "--memory", config.memory,
    "--cpu", String(config.cpu),
    "--pids", String(config.pids),
    ...(config.rootfs ? ["--rootfs", config.rootfs, "--overlay", overlayDir] : []),
    ...(config.network === "host" ? ["--network", "host"] : []),
    ...config.command
  ];

  const processHandle = spawn(RUNTIME, args, {
    detached: true,
    stdio: "inherit"
  });

  const workload = {
    id,
    name: name || profile,
    profile,
    pid: processHandle.pid,
    status: "running",
    memory: config.memory,
    cpu: config.cpu,
    pids: config.pids,
    createdAt: new Date().toISOString(),
    url: config.port ? `http://localhost:${config.port}` : null,
    overlayDir: config.rootfs ? overlayDir : null,
    stats: null,
    history: [],
    lastSnapshot: null
  };

  workloads.set(id, workload);

  processHandle.on("error", (error) => {
    workload.status = "failed";
    workload.error = error.message;
  });

  processHandle.on("exit", (code, signal) => {
    workload.status = "stopped";
    workload.exitCode = code;
    workload.signal = signal;

    console.log(`[KESTREL] Workload "${workload.name}" exited`, {
      pid: workload.pid,
      code,
      signal
    });
  });

  res.status(201).json({
    success: true,
    workload: publicWorkload(workload)
  });
});

// Change limits on a running container.
// Body: { memory: "96M", cpu: 30 }  (either or both)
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

// Set each limit to measured peak plus headroom, then apply it.
app.post("/api/workloads/:id/right-size", (req, res) => {
  const workload = workloads.get(req.params.id);
  if (!workload) {
    return res.status(404).json({ success: false, error: "Workload not found" });
  }
  if (workload.status !== "running") {
    return res.status(409).json({ success: false, error: "Workload is not running" });
  }

  const before = {
    memory: workload.memory,
    cpu: workload.cpu
  };

  try {
    const suggested = computeRightSize(workload);
    applyLimits(workload, suggested);

    res.json({
      success: true,
      before,
      after: {
        memory: workload.memory,
        cpu: workload.cpu
      },
      workload: publicWorkload(workload)
    });
  } catch (error) {
    res.status(400).json({ success: false, error: error.message });
  }
});

app.post("/api/workloads/:id/stop", (req, res) => {
  const workload = workloads.get(req.params.id);

  if (!workload) {
    return res.status(404).json({
      success: false,
      error: "Workload not found"
    });
  }

  if (workload.status !== "running") {
    return res.json({
      success: true,
      workload: publicWorkload(workload)
    });
  }

  try {
    process.kill(-workload.pid, "SIGTERM");
    workload.status = "stopping";

    res.json({
      success: true,
      workload: publicWorkload(workload)
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// "512M", "1G", "96M" -> bytes
function parseMemoryString(value) {
  const match = String(value).trim().match(/^(\d+)\s*([KMG]?)$/i);
  if (!match) return null;
  const n = Number(match[1]);
  const unit = match[2].toUpperCase();
  const multiplier = unit === "G" ? 1024 ** 3 : unit === "M" ? 1024 ** 2 : unit === "K" ? 1024 : 1;
  const bytes = n * multiplier;
  return bytes >= MIN_MEMORY ? bytes : null;
}

app.listen(PORT, "127.0.0.1", () => {
  console.log(`KESTREL API: http://127.0.0.1:${PORT}`);
});