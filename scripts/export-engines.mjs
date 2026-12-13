// Writes the table the root helper reads: engines, the owner, and the folders
// a workbench may mount. Run by install-priv.sh as your normal user.
import os from "node:os";
import path from "node:path";
import { ENGINES } from "../backend/engines.js";

const placeholders = {
  database: "{database}", user: "{user}", password: "{password}", rootPassword: "{rootPassword}"
};

// Folders a workbench may mount. Extend with a colon-separated list, for example:
//   KESTREL_WORKSPACE_ROOTS="$HOME:/mnt/c/Users/you/Documents" ./scripts/install-priv.sh
const roots = (process.env.KESTREL_WORKSPACE_ROOTS || os.homedir())
  .split(":").filter(Boolean).map((p) => path.resolve(p));

const engines = {};
for (const [id, e] of Object.entries(ENGINES)) {
  engines[id] = {
    kind: e.kind,
    workspace: !!e.workspace,
    rootfs: e.rootfs,
    memoryMb: e.memoryMb,
    memoryMinMb: e.memoryMinMb,
    cpuPercent: e.cpuPercent,
    pids: e.pids,
    containerPort: e.containerPort,
    command: e.command(placeholders)
  };
}

process.stdout.write(JSON.stringify({
  root: process.env.KESTREL_ROOT,
  owner: { uid: process.getuid(), gid: process.getgid() },
  workspaceRoots: roots,
  engines
}, null, 2) + "\n");
