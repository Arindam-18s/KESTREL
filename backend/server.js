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

const workloads = new Map();

// Only approved workload profiles can be launched.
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
    command: [
      "/bin/busybox",
      "httpd",
      "-f",
      "-p",
      "8080",
      "-h",
      "/www"
    ]
  }
};

app.get("/api/health", (req, res) => {
  res.json({
    status: "online",
    runtime: fs.existsSync(RUNTIME),
    rootfs: fs.existsSync(ROOTFS),
    cgroupsV2: fs.existsSync(
      "/sys/fs/cgroup/cgroup.controllers"
    )
  });
});

app.get("/api/workloads", (req, res) => {
  res.json({
    success: true,
    workloads: [...workloads.values()]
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

    ...(config.network === "host"
      ? ["--network", "host"]
      : []),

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
    url: config.port
    ? `http://localhost:${config.port}`
    : null,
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

    console.log(
      `[KESTREL] Workload "${workload.name}" exited`,
      {
        pid: workload.pid,
        code,
        signal
      }
    );
  });

  res.status(201).json({
    success: true,
    workload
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
      workload
    });
  }

  try {
    // Stop the runtime process group.
    process.kill(-workload.pid, "SIGTERM");

    workload.status = "stopping";

    res.json({
      success: true,
      workload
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