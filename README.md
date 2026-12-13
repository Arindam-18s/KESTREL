# KESTREL

A small container runtime written in C, with a Node.js API, a command-line tool, and a live dashboard.

KESTREL creates disposable, isolated sandboxes for MySQL, Python, and Node.js. Each sandbox has its own filesystem, network address, memory, CPU, and bandwidth limits, and an expiry time.

It was built to show how containers work at the Linux kernel level. It is not a production runtime.

## What it does

- **Isolation:** each sandbox gets its own PID, hostname, mount, and network namespace.
- **Shared images:** many sandboxes run from one image on disk. Each one stores only its own writes, using overlayfs.
- **Enforced limits:** memory, CPU, and process count are set through cgroups v2, and you can change them on a running sandbox.
- **Bandwidth caps:** per-sandbox download and upload limits using `tc` token-bucket shaping. TCP slows down instead of stalling.
- **Right-sizing:** lowers each sandbox's limits to its measured use plus 20 percent headroom.
- **Expiry:** sandboxes stop automatically after 5 minutes to 4 hours. They can be extended, up to 4 hours total.
- **Seeded MySQL:** MySQL 8.0 sandboxes load a template (`shop` or `blog`), accept SQL, export to `.sql`, and reset to the template.
- **Connection strings:** each sandbox shows a JDBC string and a JavaScript string, reachable from Windows apps on `127.0.0.1`.

## Engines

| Engine | Kind | Ready when | Extracted size on disk |
|---|---|---|---|
| MySQL 8.0 | database, seeded from a template | the bootstrap writes a ready marker | 273 MB (trimmed from 785 MB) |
| Python 3.12 | web server on port 8000, serves `/www` | the port accepts connections | 40 MB (trimmed from 49 MB) |
| Node.js 22 | web server on port 3000 | the port accepts connections | 137 MB (trimmed from 145 MB) |

These are extracted sizes on disk, not download sizes. The MySQL "before" number is our own extracted export, not the official image's published size. Engines are defined in one file, `backend/engines.js`.

## Verified

`tests/verify.sh` starts two MySQL sandboxes and one Python sandbox, then checks:

- **Database isolation:** one sandbox cannot see or query another's database. PASS
- **Network isolation:** one sandbox cannot reach another sandbox's container address. PASS
- **Bandwidth cap:** unlimited ran at about 292 MB/s, capped at 2 Mbit/s ran at 239 KB/s, and unlimited again ran at 517 MB/s. PASS
- **Cleanup:** no container folders or cgroups are left after stop. PASS

Result on the test machine: 8 passed, 0 failed.

Connections tested from:

- Node.js with `mysql2`
- A Java servlet in an Eclipse Dynamic Web Project on Tomcat 11, using MySQL Connector/J 8.3.0
- A plain Java program with the same driver

## Requirements

- Windows 11 with WSL2 (Ubuntu), with cgroup v2 enabled. Check with `stat -fc %T /sys/fs/cgroup`, which should print `cgroup2fs`.
- A Linux kernel with namespaces, cgroups v2, overlayfs, veth, and `tc`
- Node.js 18 or newer, Python 3, GCC, `iptables`, and `iproute2`
- `crane` (builds the images) and `mysql-client`
- Java 17 or newer, only for the Eclipse example

## Setup

Build the runtime:

~~~bash
gcc -Wall -Wextra -std=gnu11 src/main.c -o build/kestrel
~~~

Build the images. This downloads the official images once, then trims them:

~~~bash
./scripts/build-images.sh
~~~

Install the privileged helper once. This is the only step that asks for your sudo password:

~~~bash
./scripts/install-priv.sh
~~~

Start the backend in terminal 1. It runs as your user:

~~~bash
cd backend && node server.js
~~~

Start the dashboard in terminal 2:

~~~bash
cd dashboard && npm install && npm run dev
~~~

Open http://localhost:5173.

## Using it

Dashboard: click a template to launch a MySQL sandbox, then copy its JDBC or JavaScript string.

Command line:

~~~bash
bin/kestrel-db templates
bin/kestrel-db up orders shop --ttl 120
bin/kestrel-db ls
bin/kestrel-db url orders --jdbc
bin/kestrel-db export orders orders.sql
bin/kestrel-db down orders
~~~

API: `POST /api/sandboxes` with a body such as `{"name":"web1","engine":"python","ttlMinutes":30}`. See `backend/server.js` for every endpoint.

## Limits

- **No persistence.** Stopping a sandbox, or restarting the backend, deletes its data. Export first if you need it.
- **Connection strings change** when a sandbox is created, because each one gets a new random login and password.
- **One machine only.** Only a small helper runs as root, and stopping the backend stops every sandbox.
- **Not secure.** Root plus `chroot` is not a security boundary. Passwords are stored and shown in plain text. Do not expose the API beyond localhost.
- **Windows access goes through WSL.** Sandboxes listen on `127.0.0.1` ports, which WSL forwards to Windows.
- **Bandwidth was measured on the Python sandbox only.**
- **Python and Node** can be created through the API and command-line tool. The dashboard's quick-launch buttons only create MySQL sandboxes.
- **Postgres and other engines** are not built yet.

## Layout

~~~text
src/main.c                runtime: namespaces, cgroups, overlayfs, veth, tc
backend/server.js         API, lifecycle, monitoring, networking, bandwidth
backend/engines.js        engine list (mysql, python, node)
bin/kestrel-db            command-line tool
dashboard/src/            React dashboard
engines/mysql/            MySQL bootstrap script, copied into the image
scripts/build-images.sh   builds and trims the images
templates/                seed SQL for MySQL sandboxes
tests/verify.sh           isolation and bandwidth checks
~~~

Generated and not committed: `build/`, `images/`, `containers/`, `logs/`, `identities.json`.
