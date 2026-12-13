// Every sandbox type the runtime can start. To add an engine: an entry here,
// an image in scripts/build-images.sh, and optional templates. After editing
// this file, run ./scripts/install-priv.sh so the root helper gets the new table.

const TAG = /^(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|SET|COMMIT|BEGIN|TRUNCATE|GRANT|REVOKE|COPY)\b/;

function splitRows(out) {
  const lines = out.split("\n").filter((l) => l.length > 0);
  const [columns = [], ...rows] = lines.map((l) => l.split("\t"));
  return { columns, rows };
}

const mysqlConnect = (s) => {
  const place = `127.0.0.1:${s.hostPort}/${s.database}`;
  return {
    url: `mysql://${s.user}:${s.password}@${place}?allowPublicKeyRetrieval=true`,
    jdbc: `jdbc:mysql://${place}?user=${s.user}&password=${s.password}&useSSL=false&allowPublicKeyRetrieval=true`,
    jdbcBase: `jdbc:mysql://${place}?useSSL=false&allowPublicKeyRetrieval=true`
  };
};

const postgresConnect = (s) => {
  const place = `127.0.0.1:${s.hostPort}/${s.database}`;
  return {
    url: `postgresql://${s.user}:${s.password}@${place}`,
    jdbc: `jdbc:postgresql://${place}?user=${s.user}&password=${s.password}`,
    jdbcBase: `jdbc:postgresql://${place}`
  };
};

const mysqlClient = {
  query: (s, sql) => ({
    cmd: "mysql",
    args: ["-h127.0.0.1", "-P", String(s.hostPort), "-u", s.user, "--batch", "--raw", s.database, "-e", sql],
    env: { MYSQL_PWD: s.password }
  }),
  dump: (s) => ({
    cmd: "mysqldump",
    args: ["-h127.0.0.1", "-P", String(s.hostPort), "-u", s.user, "--single-transaction", "--no-tablespaces", s.database],
    env: { MYSQL_PWD: s.password }
  }),
  parse: splitRows
};

const postgresClient = {
  query: (s, sql) => ({
    cmd: "psql",
    args: ["-X", "-A", "-F", "\t", "-P", "footer=off", "-v", "ON_ERROR_STOP=1",
      "-h", "127.0.0.1", "-p", String(s.hostPort), "-U", s.user, "-d", s.database, "-c", sql],
    env: { PGPASSWORD: s.password }
  }),
  dump: (s) => ({
    cmd: "pg_dump",
    args: ["-h", "127.0.0.1", "-p", String(s.hostPort), "-U", s.user, "-d", s.database,
      "--no-owner", "--no-privileges"],
    env: { PGPASSWORD: s.password }
  }),
  parse: (out) => {
    const lines = out.split("\n").filter((l) => l.length > 0);
    if (lines.length === 0 || TAG.test(lines[0])) return { columns: [], rows: [] };
    return splitRows(out);
  }
};

export const ENGINES = {
  mysql: {
    label: "MySQL 8.0 database",
    kind: "database",
    rootfs: "images/mysql/rootfs",
    templatesDir: "templates",
    templates: true,
    basePort: 3306,
    containerPort: 3306,
    memoryMb: 512,
    memoryMinMb: 192,
    cpuPercent: 50,
    pids: 128,
    ready: "marker",
    connect: mysqlConnect,
    client: mysqlClient,
    command: (s) => [
      "/bin/sh", "/usr/local/bin/kestrel-sandbox",
      s.database, s.user, s.password, s.rootPassword
    ]
  },

  postgres: {
    label: "PostgreSQL 16 database",
    kind: "database",
    rootfs: "images/postgres/rootfs",
    templatesDir: "templates/postgres",
    templates: true,
    basePort: 15432,
    containerPort: 5432,
    memoryMb: 512,
    memoryMinMb: 192,
    cpuPercent: 50,
    pids: 128,
    ready: "marker",
    connect: postgresConnect,
    client: postgresClient,
    command: (s) => [
      "/bin/sh", "/usr/local/bin/kestrel-sandbox",
      s.database, s.user, s.password, s.rootPassword
    ]
  },

  datascience: {
    label: "Python data workbench (numpy, pandas, matplotlib)",
    kind: "service",
    workspace: true,
    rootfs: "images/datascience/rootfs",
    templates: false,
    basePort: 8200,
    containerPort: 8000,
    memoryMb: 1024,
    memoryMinMb: 128,
    cpuPercent: 100,
    pids: 128,
    ready: "tcp",
    command: () => ["/usr/local/bin/kestrel-drop", "{uid}", "{gid}", "/bin/sh", "/usr/local/bin/kestrel-ds"]
  },

  python: {
    label: "Python 3.12 web server",
    kind: "service",
    rootfs: "images/python/rootfs",
    templates: false,
    basePort: 8000,
    containerPort: 8000,
    memoryMb: 128,
    memoryMinMb: 16,
    cpuPercent: 50,
    pids: 32,
    ready: "tcp",
    command: () => ["/usr/local/bin/python3", "-m", "http.server", "8000", "--directory", "/www"]
  },

  node: {
    label: "Node.js 22 web server",
    kind: "service",
    rootfs: "images/node/rootfs",
    templates: false,
    basePort: 3000,
    containerPort: 3000,
    memoryMb: 256,
    memoryMinMb: 32,
    cpuPercent: 50,
    pids: 32,
    ready: "tcp",
    command: () => [
      "/usr/local/bin/node", "-e",
      "require('http').createServer((q,s)=>s.end('Hello from KESTREL Node')).listen(3000,'0.0.0.0')"
    ]
  }
};
