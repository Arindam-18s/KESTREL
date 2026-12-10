import { useEffect, useState } from "react";

const C = {
  panel: "#14262a", line: "#2b4a50", ink: "#e8f0d0",
  lime: "#b8d94b", amber: "#f0c24b", red: "#ff6b6b", dark: "#0d1a1d"
};

export function fmtBytes(bytes) {
  if (bytes == null) return "—";
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(0)} MB`;
  return `${(bytes / 1024).toFixed(0)} KB`;
}

const fmtPct = (v) => `${Number(v ?? 0).toFixed(1)}%`;

function fmtLeft(iso) {
  const ms = Date.parse(iso) - Date.now();
  if (ms <= 0) return "expiring";
  const min = Math.ceil(ms / 60000);
  return min >= 60 ? `${Math.floor(min / 60)}h ${min % 60}m left` : `${min} min left`;
}

const card = {
  background: C.panel,
  border: `1px solid ${C.line}`,
  borderRadius: 14,
  padding: 18,
  color: C.ink
};

const box = {
  background: C.dark,
  border: `1px solid ${C.line}`,
  borderRadius: 10,
  padding: 12,
  marginTop: 12
};

const mono = { fontFamily: "ui-monospace, Menlo, monospace", fontSize: 12, wordBreak: "break-all" };

const button = (primary) => ({
  background: primary ? C.lime : "transparent",
  color: primary ? "#101d20" : C.lime,
  border: primary ? "none" : `1px solid ${C.lime}`,
  borderRadius: 8,
  padding: "6px 12px",
  fontWeight: 600,
  fontSize: 13,
  cursor: "pointer",
  textDecoration: "none"
});

function Meter({ label, value, max, format }) {
  const pct = max ? Math.min(100, ((value ?? 0) / max) * 100) : 0;
  const color = pct > 85 ? C.red : pct > 60 ? C.amber : C.lime;
  return (
    <div style={{ marginBottom: 10 }}>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
        <span>{label}</span>
        <span>{format(value)} / {format(max)}</span>
      </div>
      <div style={{ height: 8, background: C.dark, borderRadius: 4, overflow: "hidden", marginTop: 4 }}>
        <div style={{ width: `${pct}%`, height: "100%", background: color }} />
      </div>
    </div>
  );
}

function Sparkline({ values }) {
  const width = 260;
  const height = 36;
  if (values.length < 2) return <div style={{ height }} />;
  const top = Math.max(...values, 10);
  const points = values
    .map((v, i) => `${(i / (values.length - 1)) * width},${height - (Math.min(v, top) / top) * height}`)
    .join(" ");
  return (
    <svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
      <polyline fill="none" stroke={C.lime} strokeWidth="2" points={points} />
    </svg>
  );
}

export default function Sandbox({ sb, onChanged }) {
  const [sql, setSql] = useState(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = DATABASE();"
  );
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const [showLogs, setShowLogs] = useState(false);
  const [logs, setLogs] = useState("");

  const ready = sb.status === "ready";
  const canExtend = Date.parse(sb.expiresAt) < Date.parse(sb.maxExpiresAt);
  const connect = `mysql -h127.0.0.1 -P${sb.hostPort} -u${sb.user} -p${sb.password} ${sb.database}`;

  useEffect(() => {
    if (!showLogs) return;
    const load = () =>
      fetch(`/api/sandboxes/${sb.id}/logs`)
        .then((r) => r.json())
        .then((d) => setLogs(d.text ?? d.error ?? ""))
        .catch(() => {});
    load();
    const timer = setInterval(load, 2000);
    return () => clearInterval(timer);
  }, [showLogs, sb.id]);

  async function act(path) {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/sandboxes/${sb.id}${path}`, { method: "POST" });
      const data = await res.json();
      if (!data.success) setMessage(data.error);
      else if (data.before) {
        setMessage(
          `Memory ${data.before.memoryMb} → ${data.after.memoryMb} MB · CPU ${data.before.cpuPercent}% → ${data.after.cpuPercent}%`
        );
      } else if (path === "/reset") {
        setMessage("Resetting from the template...");
      }
      onChanged();
    } catch {
      setMessage("Request failed");
    } finally {
      setBusy(false);
    }
  }

  async function runSql() {
    setBusy(true);
    try {
      const res = await fetch(`/api/sandboxes/${sb.id}/query`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sql })
      });
      setResult(await res.json());
    } catch {
      setResult({ success: false, error: "Request failed" });
    } finally {
      setBusy(false);
    }
  }

  const statusText = ready
    ? "● Ready"
    : sb.status === "stopping"
      ? `● Stopping${sb.stopReason ? ` (${sb.stopReason})` : ""}`
      : "● Starting…";

  return (
    <div style={card}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <strong style={{ fontSize: 16 }}>{sb.name}</strong>
        <span style={{ fontSize: 12, color: ready ? C.lime : C.amber }}>{statusText}</span>
      </div>
      <div style={{ fontSize: 12, opacity: 0.7, marginTop: 4 }}>
        {sb.template} template · {fmtLeft(sb.expiresAt)}
      </div>
      {sb.error && <div style={{ fontSize: 13, color: C.red, marginTop: 6 }}>{sb.error}</div>}

      <div style={{ marginTop: 14 }}>
        <Meter label="CPU" value={sb.stats?.cpuPercent} max={sb.cpuLimitPercent} format={fmtPct} />
        <Meter label="Memory in use" value={sb.stats?.anonBytes} max={sb.memoryLimitBytes} format={fmtBytes} />
      </div>
      <Sparkline values={sb.history.map((h) => h.cpu)} />

      <div style={box}>
        <div style={mono}>host 127.0.0.1 · port {sb.hostPort}</div>
        <div style={mono}>database {sb.database} · user {sb.user}</div>
        <div style={mono}>password {sb.password}</div>
        <div style={{ ...mono, opacity: 0.7, marginTop: 6 }}>{connect}</div>
      </div>

      <textarea
        value={sql}
        onChange={(e) => setSql(e.target.value)}
        disabled={!ready}
        rows={3}
        style={{
          width: "100%",
          marginTop: 12,
          background: C.dark,
          color: C.ink,
          border: `1px solid ${C.line}`,
          borderRadius: 6,
          padding: 8,
          ...mono
        }}
      />
      <button style={{ ...button(true), marginTop: 6 }} disabled={busy || !ready} onClick={runSql}>
        Run SQL
      </button>

      {result && !result.success && (
        <pre style={{ ...mono, color: C.red, whiteSpace: "pre-wrap", marginTop: 10 }}>{result.error}</pre>
      )}
      {result?.success && result.columns.length === 0 && (
        <div style={{ marginTop: 10, color: C.lime }}>Query OK</div>
      )}
      {result?.success && result.columns.length > 0 && (
        <div style={{ overflowX: "auto", marginTop: 10 }}>
          <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 13 }}>
            <thead>
              <tr>
                {result.columns.map((c, i) => (
                  <th key={i} style={{ textAlign: "left", borderBottom: `1px solid ${C.line}`, padding: 4 }}>{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {result.rows.map((row, r) => (
                <tr key={r}>
                  {row.map((cell, c) => (
                    <td key={c} style={{ padding: 4, borderBottom: "1px solid #14262a" }}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 14 }}>
        <a
          href={`/api/sandboxes/${sb.id}/export`}
          download
          style={{ ...button(false), opacity: ready ? 1 : 0.4, pointerEvents: ready ? "auto" : "none" }}
        >
          Export .sql
        </a>
        <button style={button(false)} disabled={busy || !canExtend} onClick={() => act("/extend")}>
          +30 min
        </button>
        <button style={button(false)} disabled={busy || !ready} onClick={() => act("/right-size")}>
          Right-size
        </button>
        <button style={button(false)} disabled={busy} onClick={() => act("/reset")}>
          Reset
        </button>
        <button style={button(false)} onClick={() => setShowLogs((v) => !v)}>
          {showLogs ? "Hide logs" : "Logs"}
        </button>
        <button style={button(false)} disabled={busy} onClick={() => act("/stop")}>
          Stop &amp; delete
        </button>
      </div>

      {message && <p style={{ fontSize: 13, marginTop: 10, color: C.lime }}>{message}</p>}

      {showLogs && (
        <pre style={{ ...mono, ...box, maxHeight: 220, overflow: "auto", whiteSpace: "pre-wrap", color: C.ink }}>
          {logs || "No output yet."}
        </pre>
      )}
    </div>
  );
}
