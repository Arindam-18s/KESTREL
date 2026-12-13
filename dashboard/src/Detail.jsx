import { useEffect, useState } from "react";
import { T, Btn, StatusDot, Meter, field, mono, fmtBytes, fmtPct, uptime, remaining } from "./ui";

const drawer = {
  position: "fixed", top: 0, right: 0, bottom: 0, width: 500, maxWidth: "100vw",
  background: T.surface, borderLeft: `1px solid ${T.line}`, overflowY: "auto",
  zIndex: 40, boxShadow: "-20px 0 60px rgba(0,0,0,0.35)"
};

const box = { background: T.bg, border: `1px solid ${T.line}`, borderRadius: 6 };

export default function Detail({ sb, act, onClose }) {
  const isDb = sb.kind === "database";
  const tabs = isDb
    ? ["Overview", "Connect", "Logs", "Query", "Limits"]
    : ["Overview", "Connect", "Logs", "Limits"];
  const [tab, setTab] = useState("Overview");

  useEffect(() => setTab("Overview"), [sb.id]);

  const ready = sb.status === "ready";

  return (
    <aside style={drawer}>
      <div style={{ padding: "18px 22px", borderBottom: `1px solid ${T.line}` }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
          <div>
            <div style={{ fontSize: 20, fontWeight: 700 }}>{sb.name}</div>
            <div style={{ ...mono, color: T.muted, marginTop: 4 }}>{sb.id.slice(0, 12)} · {sb.label}</div>
            <div style={{ marginTop: 8 }}><StatusDot status={sb.status} /></div>
          </div>
          <button onClick={onClose} style={{ background: "none", border: "none", color: T.muted, fontSize: 24, cursor: "pointer", lineHeight: 1 }}>×</button>
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 16 }}>
          {!isDb && (
            <Btn kind="primary" href={ready ? sb.url : undefined} disabled={!ready}>Open in browser</Btn>
          )}
          {isDb && (
            <Btn kind="primary" href={ready ? `/api/sandboxes/${sb.id}/export` : undefined} download disabled={!ready}>
              Export .sql
            </Btn>
          )}
          {isDb && (
            <Btn disabled={!ready} onClick={async () => {
              const r = await act(sb.id, "reset");
              if (r.success) onClose();
            }}>Reset</Btn>
          )}
          <Btn kind="danger" onClick={async () => {
            const r = await act(sb.id, "stop");
            if (r.success) onClose();
          }}>Stop &amp; delete</Btn>
        </div>
      </div>

      <div style={{ display: "flex", gap: 6, padding: "0 22px", borderBottom: `1px solid ${T.line}` }}>
        {tabs.map((t) => (
          <button key={t} onClick={() => setTab(t)} style={{
            background: "none", border: "none", cursor: "pointer", padding: "12px 10px",
            color: tab === t ? T.text : T.muted, fontWeight: 600, fontSize: 13,
            borderBottom: `2px solid ${tab === t ? T.blue : "transparent"}`
          }}>{t === "Query" ? "SQL console" : t}</button>
        ))}
      </div>

      <div style={{ padding: 22 }}>
        {tab === "Overview" && <Overview sb={sb} />}
        {tab === "Connect" && <Connect sb={sb} />}
        {tab === "Logs" && <Logs sb={sb} />}
        {tab === "Query" && isDb && <Query sb={sb} />}
        {tab === "Limits" && <Limits sb={sb} act={act} />}
      </div>
    </aside>
  );
}

function Grid({ rows }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "140px 1fr", rowGap: 10, columnGap: 12, fontSize: 13 }}>
      {rows.map(([k, v]) => (
        <div key={k} style={{ display: "contents" }}>
          <span style={{ color: T.muted }}>{k}</span>
          <span style={{ wordBreak: "break-all" }}>{v}</span>
        </div>
      ))}
    </div>
  );
}

function Spark({ values }) {
  const w = 300;
  const h = 48;
  if (values.length < 2) return <div style={{ height: h, marginTop: 14 }} />;
  const top = Math.max(...values, 5);
  const pts = values
    .map((v, i) => `${(i / (values.length - 1)) * w},${h - (Math.min(v, top) / top) * h}`)
    .join(" ");
  return (
    <svg width="100%" height={h} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" style={{ display: "block", marginTop: 14 }}>
      <polyline fill="none" stroke={T.brand} strokeWidth="2" points={pts} />
    </svg>
  );
}

function Overview({ sb }) {
  return (
    <>
      <Grid rows={[
        ["Engine", sb.label],
        ["Address", `127.0.0.1:${sb.hostPort}`],
        ["Container IP", sb.ip],
        ["Uptime", uptime(sb.createdAt)],
        ["Expires", remaining(sb.expiresAt)],
        ["Bandwidth cap", sb.bandwidthMbit ? `${sb.bandwidthMbit} Mbit/s` : "unlimited"]
      ]} />
      <div style={{ marginTop: 22 }}>
        <Meter label="CPU" value={sb.stats?.cpuPercent} max={sb.cpuLimitPercent} format={fmtPct} />
        <Meter label="Memory in use" value={sb.stats?.anonBytes} max={sb.memoryLimitBytes} format={fmtBytes} />
      </div>
      <Spark values={sb.history.map((h) => h.cpu)} />
      <div style={{ fontSize: 12, color: T.muted, marginTop: 8 }}>
        Download {sb.net?.downMbps ?? 0} Mbit/s · Upload {sb.net?.upMbps ?? 0} Mbit/s
      </div>
    </>
  );
}

function CopyRow({ label, value, disabled, multiline }) {
  const [done, setDone] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setDone(true);
      setTimeout(() => setDone(false), 1400);
    } catch {}
  }
  return (
    <div style={{ marginBottom: 18 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
        <span style={{ fontSize: 12, color: T.muted }}>{label}</span>
        <Btn small disabled={disabled} onClick={copy}>{done ? "Copied" : "Copy"}</Btn>
      </div>
      <pre style={{
        ...mono, ...box, margin: 0, padding: 10, overflowX: "auto",
        whiteSpace: multiline ? "pre" : "pre-wrap"
      }}>{value}</pre>
    </div>
  );
}

function Connect({ sb }) {
  const ready = sb.status === "ready";
  if (sb.kind !== "database") {
    const url = `http://localhost:${sb.hostPort}`;
    return (
      <>
        <CopyRow label="URL" value={url} disabled={!ready} />
        <CopyRow label="curl" value={`curl ${url}/`} disabled={!ready} />
      </>
    );
  }
  const plain = sb.connect.url;
  const spring = [
    `spring.datasource.url=${sb.jdbcBase}`,
    `spring.datasource.username=${sb.user}`,
    `spring.datasource.password=${sb.password}`
  ].join("\n");
  return (
    <>
      <CopyRow label="JDBC (Java)" value={sb.jdbcUrl} disabled={!ready} />
      <CopyRow label="JavaScript" value={plain} disabled={!ready} />
      <CopyRow label="Spring Boot" value={spring} disabled={!ready} multiline />
    </>
  );
}

function Logs({ sb }) {
  const [text, setText] = useState("");
  useEffect(() => {
    let live = true;
    const load = () =>
      fetch(`/api/sandboxes/${sb.id}/logs`)
        .then((r) => r.json())
        .then((d) => { if (live) setText(d.text ?? d.error ?? ""); })
        .catch(() => {});
    load();
    const timer = setInterval(load, 2000);
    return () => { live = false; clearInterval(timer); };
  }, [sb.id]);

  return (
    <pre style={{
      ...mono, ...box, margin: 0, padding: 12, minHeight: 320, maxHeight: 560,
      overflow: "auto", whiteSpace: "pre-wrap"
    }}>{text || "No output yet."}</pre>
  );
}

const DEFAULT_SQL = {
  mysql: "SELECT table_name FROM information_schema.tables WHERE table_schema = DATABASE();",
  postgres: "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public';"
};

function Query({ sb }) {
  const [sql, setSql] = useState(DEFAULT_SQL[sb.engine] ?? DEFAULT_SQL.mysql);
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const ready = sb.status === "ready";

  useEffect(() => {
    setSql(DEFAULT_SQL[sb.engine] ?? DEFAULT_SQL.mysql);
    setResult(null);
  }, [sb.id, sb.engine]);

  async function run() {
    if (!ready || busy || !sql.trim()) return;
    setBusy(true);
    try {
      const r = await fetch(`/api/sandboxes/${sb.id}/query`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sql })
      });
      setResult(await r.json());
    } catch {
      setResult({ success: false, error: "Request failed. Is the backend running?" });
    } finally {
      setBusy(false);
    }
  }

  function onKeyDown(e) {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      run();
    }
  }

  return (
    <div style={{
      border: `1px solid ${T.brand}`, borderRadius: 12, padding: 16,
      background: T.raised, boxShadow: `0 0 0 3px ${T.brand}22`
    }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, marginBottom: 12 }}>
        <div>
          <div style={{ fontWeight: 700, fontSize: 15 }}>SQL console</div>
          <div style={{ fontSize: 12, color: T.muted, marginTop: 3, lineHeight: 1.5 }}>
            Runs as this environment's own login on <span style={mono}>{sb.database}</span>.
            Only its own tables are visible. Ctrl+Enter to run.
          </div>
        </div>
        <Btn kind="brand" disabled={!ready || busy} onClick={run}>
          {busy ? "Running…" : "Run ▶"}
        </Btn>
      </div>

      <textarea
        value={sql}
        onChange={(e) => setSql(e.target.value)}
        onKeyDown={onKeyDown}
        disabled={!ready}
        rows={6}
        spellCheck={false}
        style={{
          ...field, ...mono, fontSize: 13, lineHeight: 1.5, minHeight: 120,
          background: T.surface, resize: "vertical"
        }}
      />

      {!ready && (
        <div style={{ fontSize: 12, color: T.amber, marginTop: 8 }}>
          The console opens once this environment shows Running.
        </div>
      )}

      <div style={{ marginTop: 14 }}>
        {!result && ready && (
          <div style={{ fontSize: 13, color: T.muted }}>Results appear here.</div>
        )}

        {result && !result.success && (
          <div style={{
            border: `1px solid ${T.red}`, borderRadius: 8, padding: 12,
            color: T.red, ...mono, whiteSpace: "pre-wrap", background: T.surface
          }}>{result.error}</div>
        )}

        {result?.success && result.columns.length === 0 && (
          <div style={{ fontSize: 13, color: T.green }}>Query OK, no rows returned.</div>
        )}

        {result?.success && result.columns.length > 0 && (
          <>
            <div style={{ fontSize: 12, color: T.muted, marginBottom: 8 }}>
              {result.rows.length} row{result.rows.length === 1 ? "" : "s"}
            </div>
            <div style={{ overflowX: "auto", border: `1px solid ${T.line}`, borderRadius: 8, background: T.surface }}>
              <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 13 }}>
                <thead>
                  <tr>
                    {result.columns.map((c, i) => (
                      <th key={i} style={{
                        textAlign: "left", padding: "8px 10px", color: T.muted, fontWeight: 600,
                        borderBottom: `1px solid ${T.line}`, background: T.raised
                      }}>{c}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {result.rows.map((row, r) => (
                    <tr key={r}>
                      {row.map((cell, c) => (
                        <td key={c} style={{ padding: "7px 10px", borderBottom: `1px solid ${T.line}` }}>{cell}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function Section({ title, children }) {
  return (
    <div style={{ marginBottom: 26 }}>
      <div style={{ fontSize: 11, color: T.muted, textTransform: "uppercase", letterSpacing: 1.2, marginBottom: 10 }}>{title}</div>
      {children}
    </div>
  );
}

function Limits({ sb, act }) {
  const [note, setNote] = useState(null);
  const ready = sb.status === "ready";
  const canExtend = Date.parse(sb.expiresAt) < Date.parse(sb.maxExpiresAt);

  async function go(action, body) {
    const r = await act(sb.id, action, body);
    if (!r.success) return;
    if (action === "right-size") {
      setNote(`Memory ${r.before.memoryMb} → ${r.after.memoryMb} MB · CPU ${r.before.cpuPercent}% → ${r.after.cpuPercent}%`);
    } else if (action === "extend") {
      setNote("Extended by 30 minutes");
    } else if (action === "bandwidth") {
      setNote(body.mbit ? `Capped at ${body.mbit} Mbit/s` : "Cap removed");
    }
  }

  return (
    <>
      <Section title="Resources">
        <div style={{ color: T.muted, fontSize: 13, marginBottom: 12 }}>
          Memory {fmtBytes(sb.memoryLimitBytes)} · CPU {sb.cpuLimitPercent}%
        </div>
        <Btn disabled={!ready} onClick={() => go("right-size")}>Right-size to usage</Btn>
      </Section>

      <Section title="Bandwidth">
        <div style={{ display: "flex", gap: 8 }}>
          <Btn small disabled={!ready} onClick={() => go("bandwidth", { mbit: 2 })}>2 Mbit</Btn>
          <Btn small disabled={!ready} onClick={() => go("bandwidth", { mbit: 20 })}>20 Mbit</Btn>
          <Btn small disabled={!ready} onClick={() => go("bandwidth", { mbit: null })}>Unlimited</Btn>
        </div>
      </Section>

      <Section title="Lifetime">
        <Btn disabled={!ready || !canExtend} onClick={() => go("extend")}>+30 minutes</Btn>
      </Section>

      {note && <div style={{ color: T.brand, fontSize: 13 }}>{note}</div>}
    </>
  );
}
