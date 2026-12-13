// Writes the engine table the privileged helper reads. Commands come from
// engines.js, with sandbox fields left as placeholders that the helper fills in.
import { ENGINES } from "../backend/engines.js";

const placeholders = {
  database: "{database}", user: "{user}", password: "{password}", rootPassword: "{rootPassword}"
};

const engines = {};
for (const [id, e] of Object.entries(ENGINES)) {
  engines[id] = {
    kind: e.kind,
    rootfs: e.rootfs,
    memoryMb: e.memoryMb,
    memoryMinMb: e.memoryMinMb,
    cpuPercent: e.cpuPercent,
    pids: e.pids,
    containerPort: e.containerPort,
    command: e.command(placeholders)
  };
}
process.stdout.write(JSON.stringify({ root: process.env.KESTREL_ROOT, engines }, null, 2) + "\n");
