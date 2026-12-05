# KESTREL

### A lightweight Linux container runtime built from scratch in C.

**KESTREL** is an experimental Linux container runtime designed to run isolated workloads with configurable resource limits. It explores the core Linux mechanisms behind containerization, including namespaces, cgroups, process isolation, and filesystem isolation.

The goal is to understand and implement container-runtime fundamentals without relying on Docker or other existing container engines.

---

## Overview

KESTREL provides a minimal environment for running Linux processes with resource constraints and isolation.

Instead of wrapping an existing container engine, KESTREL directly interacts with Linux kernel features to create and manage isolated processes.

The project also includes a React-based dashboard, **KESTREL Flight Deck**, which will provide a visual interface for managing workloads and monitoring runtime activity.

## Key Features

- **Process Isolation** — Uses Linux namespaces to isolate processes.
- **UTS Isolation** — Allows workloads to use their own hostname.
- **PID Isolation** — Provides an isolated process ID namespace.
- **Mount Isolation** — Separates mount namespaces and filesystem views.
- **Filesystem Isolation** — Uses `chroot` to provide a separate root filesystem.
- **Memory Limits** — Controls workload memory through cgroups v2.
- **CPU Limits** — Configures CPU usage quotas.
- **Process Limits** — Restricts the number of processes a workload can create.
- **Interactive Shell** — Supports running commands inside the isolated environment.
- **Flight Deck Dashboard** — A React-based interface currently under development.

## Tech Stack

| Component | Technology |
|---|---|
| Runtime | C |
| Operating System | Linux |
| Process Isolation | Linux Namespaces |
| Resource Management | cgroups v2 |
| Filesystem Isolation | chroot |
| Frontend | React |
| Build Tool | Vite |
| Styling | CSS |
| Icons | Lucide React |

## Architecture

```text
                 KESTREL
                    |
          +---------+---------+
          |                   |
     C Runtime           Flight Deck
          |                   |
    Linux Kernel          React + Vite
          |
    +-----+------+
    |            |
 Namespaces    cgroups v2
    |            |
    |       +----+-----+
    |       |    |     |
    |    Memory CPU   PIDs
    |
    +-- UTS Namespace
    +-- PID Namespace
    +-- Mount Namespace
    |
  Isolated Workload
    |
  Separate Root Filesystem
```

## Getting Started

### Requirements

- Linux environment
- GCC
- Linux kernel with namespace support
- cgroups v2
- Node.js and npm (for the dashboard)

> **Note:** KESTREL is currently developed and tested in an Ubuntu environment using WSL2.

### 1. Clone the repository

```bash
git clone https://github.com/YOUR_USERNAME/KESTREL.git
cd KESTREL
```

### 2. Build the runtime

```bash
mkdir -p build
gcc -Wall -Wextra -std=gnu11 src/main.c -o build/kestrel
```

### 3. Run a workload

Run a shell inside the isolated environment:

```bash
sudo ./build/kestrel run /bin/sh
```

### 4. Configure resource limits

KESTREL supports configurable memory, CPU, and process limits.

```bash
sudo ./build/kestrel run \
  --memory 256M \
  --cpu 75 \
  --pids 64 \
  /bin/sh
```

Example configuration:

| Resource | Limit |
|---|---:|
| Memory | 256 MB |
| CPU | 75% |
| Processes | 64 |

### 5. Launch the dashboard

```bash
cd dashboard
npm install
npm run dev
```

Open the local URL printed by Vite in your browser.

> The dashboard is currently a frontend prototype using sample data. Runtime integration is planned as the next development milestone.

## Project Structure

```text
KESTREL/
│
├── build/                  # Compiled runtime binary
│
├── dashboard/              # React + Vite dashboard
│   ├── src/
│   │   ├── App.jsx
│   │   └── index.css
│   └── package.json
│
├── docs/                   # Project documentation
│
├── include/                # Header files
│
├── rootfs/                 # Minimal workload root filesystem
│
├── src/
│   └── main.c              # Core runtime implementation
│
├── tests/                  # Runtime tests
│
└── README.md
```

## Development Roadmap

- [x] Initial C-based runtime
- [x] Process execution using Linux namespaces
- [x] UTS, PID, and mount namespace isolation
- [x] Basic filesystem isolation using chroot
- [x] cgroups v2 integration
- [x] Configurable memory limits
- [x] Configurable CPU limits
- [x] Configurable process limits
- [x] Basic interactive shell execution
- [x] Initial React dashboard
- [ ] Connect Flight Deck to the C runtime
- [ ] Workload lifecycle management
- [ ] Live CPU and memory monitoring
- [ ] Network namespace management
- [ ] Improved filesystem isolation
- [ ] Capability restrictions and syscall filtering
- [ ] Expanded testing and documentation

## Security Disclaimer

KESTREL is an educational and experimental project, not a production-ready container runtime.

Its current isolation mechanisms are limited. In particular, `chroot` alone is not a complete security boundary. Additional hardening, including capability restrictions, syscall filtering, and stronger filesystem isolation, is required before considering it suitable for untrusted workloads.

Run it only in an environment you control.

## Project Goal

KESTREL aims to explore how modern containerization works at the Linux kernel level by building a minimal runtime from the ground up.

**Understand the kernel. Build the isolation. Control the workload.**

---

*KESTREL — Lightweight Linux Workload Isolation.*
