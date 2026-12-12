// Every sandbox type the runtime can start. To add an engine, add an entry here
// and an image in scripts/build-images.sh. The server and API need no changes.
export const ENGINES = {
  mysql: {
    label: "MySQL 8.0 database",
    kind: "database",            // gets a database, login, and a seed template
    rootfs: "images/mysql/rootfs",
    basePort: 3306,
    containerPort: 3306,
    memoryMb: 512,
    memoryMinMb: 192,
    cpuPercent: 50,
    pids: 128,
    ready: "marker",             // the container writes /kestrel-ready when it can serve
    templates: true,
    command: (s) => [
      "/bin/sh", "/usr/local/bin/kestrel-sandbox",
      s.database, s.user, s.password, s.rootPassword
    ]
  },

  python: {
    label: "Python 3.12 web server",
    kind: "service",             // a web process serving files from /www
    rootfs: "images/python/rootfs",
    basePort: 8000,
    containerPort: 8000,
    memoryMb: 128,
    memoryMinMb: 16,
    cpuPercent: 50,
    pids: 32,
    ready: "tcp",                // ready when the port accepts connections
    templates: false,
    command: () => ["/usr/local/bin/python3", "-m", "http.server", "8000", "--directory", "/www"]
  },

  node: {
    label: "Node.js 22 web server",
    kind: "service",
    rootfs: "images/node/rootfs",
    basePort: 3000,
    containerPort: 3000,
    memoryMb: 256,
    memoryMinMb: 32,
    cpuPercent: 50,
    pids: 32,
    ready: "tcp",
    templates: false,
    command: () => [
      "/usr/local/bin/node", "-e",
      "require('http').createServer((q,s)=>s.end('Hello from KESTREL Node')).listen(3000,'0.0.0.0')"
    ]
  }
};
