import { useEffect, useState } from "react";
import { C, panel, inset, mono, button, fmtBytes, fmtPct, fmtLeft, Meter, Sparkline, Pill } from "./ui";

const xmlEscape = (s) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");

// Every string a project might need, built from the sandbox's own values
export function connectionStrings(sb) {
  return {
    jdbc: sb.jdbcUrl,
    js: `mysql://${sb.user}:${sb.password}@127.0.0.1:${sb.hostPort}/${sb.database}?allowPublicKeyRetrieval=true`,
    tomcat: [
      "<Context>",
      `  <Resource name="jdbc/kestrel" auth="Container" type="javax.sql.DataSource"`,
      `            driverClassName="com.mysql.cj.jdbc.Driver"`,
      `            url="${xmlEscape(sb.jdbcBase)}"`,
      `            username="${sb.user}" password="${sb.password}"`,
      `            maxTotal="10" maxIdle="5" maxWaitMillis="10000"/>`,
      "</Context>"
    ].join("\n")
  };
}

export default function Sandbox({ sb, onChanged }) {
  const [sql, setSql] = useState(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = DATABASE();"
  );
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const [copied, setCopied] = useState(null);
  const [showLogs, setShowLogs] = useState(false);
  const [logs, setLogs] = useState("");

  const ready = sb.status === "ready";
  const canExtend = Date.parse(sb.expiresAt) < Date.parse(sb.maxExpiresAt);
  const strings = connectionStrings(sb);

  const statusColor = ready ? C.lime : sb.status === "stopping" ? C.red : C.amber;
  const statusText = ready ? "Ready" : sb.status === "stopping" ? "Stopping" : "Starting";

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

  async function copy(label, text) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
      setTimeout(() => setCopied(null), 1500);
    } catch {
      setMessage("Copy failed. Select the text and copy it by hand.");
    }
  }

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

  return (
    <div style={panel}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <strong style={{ fontSize: 17 }}>{sb.name}</strong>
        <Pill text={statusText} color={statusColor} />
      </div>
      <div style={{ fontSize: 12, opacity: 0.7, marginTop: 4 }}>
        {sb.template} template · port {sb.hostPort} · {fmtLeft(sb.expiresAt)}
      </div>
      {sb.error && <div style={{ fontSize: 13, color: C.red, marginTop: 6 }}>{sb.error}</div>}

      <div style={{ marginTop: 14 }}>
        <Meter label="CPU" value={sb.stats?.cpuPercent} max={sb.cpuLimitPercent} format={fmtPct} />
        <Meter label="Memory in use" value={sb.stats?.anonBytes} max={sb.memoryLimitBytes} format={fmtBytes} />
      </div>
      <Sparkline values={sb.history.map((h) => h.cpu)} />

      <div style={{ ...inset, marginTop: 14 }}>
        <div style={{ fontSize: 12, opacity: 0.7, marginBottom: 8 }}>
          Connection strings {ready ? "" : "(work once this shows Ready)"}
        </div>
        <div style={mono}><b>Java</b>  {strings.jdbc}</div>
        <div style={{ ...mono, marginTop: 6 }}><b>JavaScript</b>  {strings.js}</div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10, alignItems: "center" }}>
          <button style={button("primary")} onClick={() => copy("Java", strings.jdbc)}>
            Copy Java URL
          </button>
          <button style={button("ghost")} onClick={() => copy("JavaScript", strings.js)}>
            Copy JS string
          </button>
          <button style={button("ghost")} onClick={() => copy("Tomcat", strings.tomcat)}>
            Copy Tomcat context.xml
          </button>
          {copied && <span style={{ fontSize: 12, color: C.lime }}>Copied {copied}</span>}
        </div>
      </div>

      <textarea
        value={sql}
        onChange={(e) => setSql(e.target.value)}
        disabled={!ready}
        rows={3}
        style={{
          width: "100%",
          marginTop: 14,
          background: C.dark,
          color: C.ink,
          border: `1px solid ${C.line}`,
          borderRadius: 6,
          padding: 8,
          boxSizing: "border-box",
          ...mono
        }}
      />
      <button style={{ ...button("primary", busy || !ready), marginTop: 6 }} disabled={busy || !ready} onClick={runSql}>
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
          style={{ ...button("ghost", !ready), pointerEvents: ready ? "auto" : "none" }}
        >
          Export .sql
        </a>
        <button style={button("ghost", busy || !canExtend)} disabled={busy || !canExtend} onClick={() => act("/extend")}>
          +30 min
        </button>
        <button style={button("ghost", busy || !ready)} disabled={busy || !ready} onClick={() => act("/right-size")}>
          Right-size
        </button>
        <button style={button("ghost", busy)} disabled={busy} onClick={() => act("/reset")}>
          Reset
        </button>
        <button style={button("ghost")} onClick={() => setShowLogs((v) => !v)}>
          {showLogs ? "Hide logs" : "Logs"}
        </button>
        <button style={button("danger", busy)} disabled={busy} onClick={() => act("/stop")}>
          Stop &amp; delete
        </button>
      </div>

      {message && <p style={{ fontSize: 13, marginTop: 10, color: C.lime }}>{message}</p>}

      {showLogs && (
        <pre style={{ ...mono, ...inset, marginTop: 10, maxHeight: 220, overflow: "auto", whiteSpace: "pre-wrap" }}>
          {logs || "No output yet."}
        </pre>
      )}
    </div>
  );
}
