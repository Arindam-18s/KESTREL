# KESTREL

A small container runtime in C, with a Node backend and a React dashboard.
Current product: disposable, seeded MySQL databases for developers and testers.

## What it does

- Start a MySQL 8.0 sandbox from a template (a schema with sample data) in under a minute.
- Each sandbox has its own database, login, memory limit, and IP address.
- Sandboxes cannot see each other's databases or reach each other over the network.
- Sandboxes expire automatically (5 minutes to 4 hours), and can be extended up to 4 hours total.
- Reset a sandbox to its template, export a SQL dump, or view its logs.
- Right-size a sandbox to what it actually uses.

## Run it

    # terminal 1: runtime backend (needs sudo for namespaces, cgroups, and networking)
    cd backend && sudo $(which node) server.js

    # terminal 2: dashboard
    cd dashboard && npm run dev

Open http://localhost:5173.

## Layout

    src/main.c          the runtime: namespaces, cgroups, overlayfs, veth networking
    backend/server.js   API: sandboxes, templates, limits, expiry, port mapping
    dashboard/src/      React UI
    templates/          seed schemas loaded into new sandboxes
    images/mysql/      MySQL rootfs (not in git, see below)

## Getting the MySQL image

    sudo mkdir -p images/mysql/rootfs
    sudo crane export mysql:8.0 - | sudo tar -x -C images/mysql/rootfs

Then copy `kestrel-sandbox` into `images/mysql/rootfs/usr/local/bin/`.

## Limits

- Stopping or restarting the backend ends all sandboxes and deletes their data. Export first.
- Sandboxes are not persistent yet.
- Container IPs and ports are reachable from the WSL host only.
- Educational project: root plus chroot is not a security boundary.
