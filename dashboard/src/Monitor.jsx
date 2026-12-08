import { useEffect, useState } from "react";

const card = {
  background: "#14262a",
  border: "1px solid #2b4a50",
  borderRadius: 14,
  padding: 18,
  color: "#e8f0d0",
  fontFamily: "system-ui, sans-serif"
};

const button = (ghost) => ({
  background: ghost ? "transparent" : "#b8d94b",
  color: ghost ? "#b8d94b" : "#101d20",
  border: ghost ? "1px solid #b8d94b" : "none",
  borderRadius: 8,
  padding: "6px 12px",
  fontWeight: 600,
  cursor: "pointer"
});

const PROFILES = [
  { id: "python-app", label: "+ Python" },
  { id: "node-app", label: "+ Node.js" },
  { id: "cpu-burner", label: "+ CPU burner" }
];

function fmtBytes(bytes) {
  if (bytes == null) return "—";
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024).toFixed(0)} KB`;
}

const fmtPercent = (v) => `${Number(v ?? 0).toFixed(1)}%`;
const fmtCores = (percent) => `${(percent / 100).toFixed(2)} cores`;

function Meter({ label, value, max, format }) {
  const pct = max ? Math.min(100, ((value ?? 0) / max) * 100) : 0;
  const color = pct > 85 ? "#ff6b6b" : pct > 60 ? "#f0c24b" : "#b8d94b";
  return (
    <div style={{ marginBottom: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
        <span>{label}</span>
        <span>{format(value ?? 0)} / {max ? format(max) : "no limit"}</span>
      </div>
      <div style={{ height: 8, background: "#0d1a1d", borderRadius: 4, overflow: "hidden", marginTop: 4 }}>
        <div style={{ width: `${pct}%`, height: "100%", background: color }} />
      </div>
    </div>
  );
}

function CapacityBar({ label, total, used, reserved, format }) {
  const usedPct = Math.min(100, (used / total) * 100);
  const reservedPct = Math.min(100 - usedPct, (Math.max(0, reserved - used) / total) * 100);
  const freePct = 100 - usedPct - reservedPct;
  const freed = Math.max(0, total - reserved);

  return (
    <div style={{ marginBottom: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 14 }}>
        <strong>{label}</strong>
        <span style={{ color: "#b8d94b" }}>{format(freed)} free for new workloads</span>
      </div>
      <div style={{ display: "flex", height: 14, borderRadius: 7, overflow: "hidden", marginTop: 8, background: "#0d1a1d" }}>
        <div style={{ width: `${usedPct}%`, background: "#b8d94b" }} />
        <div style={{ width: `${reservedPct}%`, background: "#f0c24b" }} />
        <div style={{ width: `${freePct}%`, background: "#2b4a50" }} />
      </div>
      <div style={{ fontSize: 12, opacity: 0.7, marginTop: 6 }}>
        <span style={{ color: "#b8d94b" }}>■</span> used {format(used)} ·{" "}
        <span style={{ color: "#f0c24b" }}>■</span> reserved but idle {format(Math.max(0, reserved - used))} ·{" "}
        <span style={{ color: "#2b4a50" }}>■</span> free · total {format(total)}
      </div>
    </div>
  );
}

function Sparkline({ values, max }) {
  const width = 260;
  const height = 40;
  if (values.length < 2) return <div style={{ height }} />;
  const top = max || Math.max(...values, 1);
  const points = values
    .map((v, i) => `${(i / (values.length - 1)) * width},${height - (Math.min(v, top) / top) * height}`)
    .join(" ");
  return (
    <svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" style={{ display: "block" }}>
      <polyline fill="none" stroke="#b8d94b" strokeWidth="2" points={points} />
    </svg>
  );
}

function ContainerCard({ w, onChanged }) {
  const [message, setMessage] = useState(null);
  const [busy, setBusy] = useState(false);

  async function call(url, method, body) {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(url, {
        method,
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined
      });
      const data = await res.json();
      if (!data.success) setMessage(data.error);
      else onChanged();
      return data;
    } catch {
      setMessage("Request failed");
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function rightSize() {
    const data = await call(`/api/workloads/${w.id}/right-size`, "POST");
    if (data?.success) {
      setMessage(`Memory ${data.before.memory} → ${data.after.memory}, CPU ${data.before.cpu}% → ${data.after.cpu}%`);
    }
  }

  const capLabel = w.bandwidthMbit ? `${w.bandwidthMbit} Mbit/s cap` : "unlimited";

  return (
    <div style={card}>
      <div>
        <strong>{w.name}</strong>{" "}
        <span style={{ opacity: 0.6 }}>({w.profile})</span>
      </div>
      {w.url && (
        <a href={w.url} target="_blank" rel="noreferrer" style={{ color: "#b8d94b", fontSize: 13 }}>
          {w.url}
        </a>
      )}

      <div style={{ marginTop: 14 }}>
        <Meter label="CPU" value={w.stats?.cpuPercent} max={w.stats?.cpuLimitPercent} format={fmtPercent} />
        <Meter label="Memory" value={w.stats?.memoryBytes} max={w.stats?.memoryLimitBytes} format={fmtBytes} />
      </div>

      <div style={{ fontSize: 13, display: "flex", justifyContent: "space-between", marginBottom: 6 }}>
        <span>↓ {w.net?.downMbps ?? 0} Mbit/s · ↑ {w.net?.upMbps ?? 0} Mbit/s</span>
        <span style={{ opacity: 0.7 }}>{capLabel}</span>
      </div>

      <Sparkline values={w.history.map((h) => h.cpu)} max={w.stats?.cpuLimitPercent} />

      <div style={{ marginTop: 14, display: "flex", flexWrap: "wrap", gap: 8 }}>
        <button style={button(true)} disabled={busy} onClick={() => call(`/api/workloads/${w.id}/bandwidth`, "PATCH", { mbit: 2 })}>
          2 Mbit
        </button>
        <button style={button(true)} disabled={busy} onClick={() => call(`/api/workloads/${w.id}/bandwidth`, "PATCH", { mbit: 20 })}>
          20 Mbit
        </button>
        <button style={button(true)} disabled={busy} onClick={() => call(`/api/workloads/${w.id}/bandwidth`, "PATCH", { mbit: null })}>
          Unlimited
        </button>
        <button style={button(true)} disabled={busy} onClick={() => call(`/api/workloads/${w.id}/limits`, "PATCH", { cpu: 10 })}>
          CPU 10%
        </button>
        <button style={button(true)} disabled={busy} onClick={() => call(`/api/workloads/${w.id}/limits`, "PATCH", { memory: "32M" })}>
          Mem 32M
        </button>
        <button style={button(false)} disabled={busy} onClick={rightSize}>
          Right-size
        </button>
        <button style={button(true)} disabled={busy} onClick={() => call(`/api/workloads/${w.id}/stop`, "POST")}>
          Stop
        </button>
      </div>

      {message && <p style={{ fontSize: 13, marginTop: 10, color: "#b8d94b" }}>{message}</p>}
    </div>
  );
}

export default function Monitor() {
  const [workloads, setWorkloads] = useState([]);
  const [capacity, setCapacity] = useState(null);
  const [error, setError] = useState(null);
  const [tick, setTick] = useState(0);
  const [note, setNote] = useState(null);

  useEffect(() => {
    let active = true;

    async function load() {
      try {
        const [w, c] = await Promise.all([
          fetch("/api/workloads").then((r) => r.json()),
          fetch("/api/capacity").then((r) => r.json())
        ]);
        if (!active) return;
        if (w.success) setWorkloads(w.workloads);
        if (c.success) setCapacity(c);
        setError(null);
      } catch {
        if (active) setError("Cannot reach the KESTREL backend");
      }
    }

    load();
    const timer = setInterval(load, 2000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [tick]);

  const refresh = () => setTick((t) => t + 1);

  async function launch(profile) {
    const name = `${profile}-${Math.floor(Math.random() * 900 + 100)}`;
    await fetch("/api/workloads", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ profile, name })
    });
    refresh();
  }

  async function rightSizeAll() {
    const running = workloads.filter((w) => w.status === "running");
    let ok = 0;
    for (const w of running) {
      const res = await fetch(`/api/workloads/${w.id}/right-size`, { method: "POST" });
      const data = await res.json();
      if (data.success) ok++;
    }
    setNote(`Right-sized ${ok} of ${running.length} containers`);
    refresh();
  }

  const running = workloads.filter((w) => w.status === "running");

  return (
    <section style={{ margin: "24px 0" }}>
      <h2 style={{ color: "#b8d94b" }}>Live Resource Monitor</h2>

      {error && <p>{error}</p>}

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 18 }}>
        {PROFILES.map((p) => (
          <button key={p.id} style={button(false)} onClick={() => launch(p.id)}>
            {p.label}
          </button>
        ))}
        <button style={button(true)} disabled={running.length === 0} onClick={rightSizeAll}>
          Right-size everything
        </button>
        {note && <span style={{ alignSelf: "center", color: "#b8d94b" }}>{note}</span>}
      </div>

      {capacity && (
        <div style={{ ...card, marginBottom: 18 }}>
          <div style={{ marginBottom: 12, fontSize: 13, opacity: 0.7 }}>
            Host capacity · {capacity.containers} running containers
          </div>
          <CapacityBar
            label="CPU"
            total={capacity.host.cpus * 100}
            used={capacity.used.cpuPercent}
            reserved={capacity.reserved.cpuPercent}
            format={fmtCores}
          />
          <CapacityBar
            label="Memory"
            total={capacity.host.memoryBytes ?? 1}
            used={capacity.used.memoryBytes}
            reserved={capacity.reserved.memoryBytes}
            format={fmtBytes}
          />
        </div>
      )}

      {!error && running.length === 0 && (
        <p>No running workloads. Launch one above.</p>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(340px, 1fr))", gap: 16 }}>
        {running.map((w) => (
          <ContainerCard key={w.id} w={w} onChanged={refresh} />
        ))}
      </div>
    </section>
  );
}