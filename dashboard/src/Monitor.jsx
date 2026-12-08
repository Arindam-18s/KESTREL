import { useEffect, useState } from "react";

const card = {
  background: "#14262a",
  border: "1px solid #2b4a50",
  borderRadius: 14,
  padding: 18,
  color: "#e8f0d0",
  fontFamily: "system-ui, sans-serif"
};

function formatBytes(bytes) {
  if (bytes == null) return "—";
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024).toFixed(0)} KB`;
}

const formatPercent = (v) => `${Number(v ?? 0).toFixed(1)}%`;

function Meter({ label, value, max, format }) {
  const pct = max ? Math.min(100, ((value ?? 0) / max) * 100) : 0;
  const color = pct > 85 ? "#ff6b6b" : pct > 60 ? "#f0c24b" : "#b8d94b";

  return (
    <div style={{ marginBottom: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
        <span>{label}</span>
        <span>
          {format(value ?? 0)} / {max ? format(max) : "no limit"}
        </span>
      </div>
      <div
        style={{
          height: 8,
          background: "#0d1a1d",
          borderRadius: 4,
          overflow: "hidden",
          marginTop: 4
        }}
      >
        <div style={{ width: `${pct}%`, height: "100%", background: color }} />
      </div>
    </div>
  );
}

function Sparkline({ values, max }) {
  const width = 260;
  const height = 40;

  if (values.length < 2) {
    return <div style={{ height }} />;
  }

  const top = max || Math.max(...values, 1);
  const points = values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * width;
      const y = height - (Math.min(v, top) / top) * height;
      return `${x},${y}`;
    })
    .join(" ");

  return (
    <svg
      width="100%"
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      style={{ display: "block" }}
    >
      <polyline fill="none" stroke="#b8d94b" strokeWidth="2" points={points} />
    </svg>
  );
}

export default function Monitor() {
  const [workloads, setWorkloads] = useState([]);
  const [error, setError] = useState(null);

  useEffect(() => {
    let active = true;

    async function load() {
      try {
        const res = await fetch("/api/workloads");
        const data = await res.json();
        if (active && data.success) {
          setWorkloads(data.workloads);
          setError(null);
        }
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
  }, []);

  const running = workloads.filter((w) => w.status === "running");

  return (
    <section style={{ margin: "24px 0" }}>
      <h2 style={{ color: "#b8d94b" }}>Live Resource Monitor</h2>

      {error && <p>{error}</p>}

      {!error && running.length === 0 && (
        <p>No running workloads. Launch one to see live stats.</p>
      )}

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fill, minmax(320px, 1fr))",
          gap: 16
        }}
      >
        {running.map((w) => (
          <div key={w.id} style={card}>
            <strong>{w.name}</strong>{" "}
            <span style={{ opacity: 0.6 }}>({w.profile})</span>

            <div style={{ marginTop: 14 }}>
              <Meter
                label="CPU"
                value={w.stats?.cpuPercent}
                max={w.stats?.cpuLimitPercent}
                format={formatPercent}
              />
              <Meter
                label="Memory"
                value={w.stats?.memoryBytes}
                max={w.stats?.memoryLimitBytes}
                format={formatBytes}
              />
            </div>

            <div style={{ fontSize: 13, marginBottom: 8 }}>
              Processes: {w.stats?.pids ?? "—"} / {w.stats?.pidsLimit ?? w.pids}
            </div>

            <Sparkline
              values={w.history.map((h) => h.cpu)}
              max={w.stats?.cpuLimitPercent}
            />
          </div>
        ))}
      </div>
    </section>
  );
}