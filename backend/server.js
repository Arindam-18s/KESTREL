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
const HISTORY_LENGTH = 60;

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

  "cpu-burner": {
    memory: "64M",
    cpu: 50,
    pids: 8,
    command: ["/bin/sh", "-c", "while true; do :; done"]
  }
};

/* ---------- cgroup readers ---------- */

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

function readCgroupSnapshot(runtimePid) {
  const dir = path.join(CGROUP_BASE, `kestrel-${runtimePid}`);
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
  const snap = readCgroupSnapshot(workload.pid);
  if (!snap) return;

  // CPU % is the change in used CPU time divided by the change in wall time.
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

// Internal bookkeeping (lastSnapshot) is not sent to the dashboard.
function publicWorkload(w) {
  const { lastSnapshot, ...rest } = w;
  return rest;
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

  const args = [
    "run",
    "--memory", config.memory,
    "--cpu", String(config.cpu),
    "--pids", String(config.pids),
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

app.listen(PORT, "127.0.0.1", () => {
  console.log(`KESTREL API: http://127.0.0.1:${PORT}`);
});