import express from "express";
import fs from "node:fs";
import path from "node:path";

const app = express();
const PORT = 3001;

app.use(express.json());

const PROJECT_ROOT = path.resolve(process.cwd(), "..");

const RUNTIME_PATH = path.join(
    PROJECT_ROOT,
    "build",
    "kestrel"
);

const ROOTFS_PATH = path.join(
    PROJECT_ROOT,
    "rootfs"
);

// Health check
app.get("/api/health", (req, res) => {
    const runtimeExists = fs.existsSync(RUNTIME_PATH);
    const rootfsExists = fs.existsSync(ROOTFS_PATH);
    const cgroupsAvailable = fs.existsSync(
        "/sys/fs/cgroup/cgroup.controllers"
    );

    res.json({
        status: "online",
        service: "KESTREL Backend",
        runtime: runtimeExists,
        rootfs: rootfsExists,
        cgroupsV2: cgroupsAvailable,
        integration: "initializing"
    });
});

// Workload endpoint — actual runtime integration comes next
app.get("/api/workloads", (req, res) => {
    res.json({
        success: true,
        workloads: [],
        message: "Runtime workload discovery is not implemented yet."
    });
});

app.listen(PORT, "127.0.0.1", () => {
    console.log("--------------------------------");
    console.log("       KESTREL BACKEND");
    console.log("--------------------------------");
    console.log(`API running at http://127.0.0.1:${PORT}`);
});