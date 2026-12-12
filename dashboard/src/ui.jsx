export const C = {
  bg: "#101d20",
  panel: "#14262a",
  line: "#2b4a50",
  ink: "#e8f0d0",
  lime: "#b8d94b",
  amber: "#f0c24b",
  red: "#ff6b6b",
  dark: "#0d1a1d"
};

export const panel = {
  background: C.panel,
  border: `1px solid ${C.line}`,
  borderRadius: 14,
  padding: 18,
  color: C.ink
};

export const inset = {
  background: C.dark,
  border: `1px solid ${C.line}`,
  borderRadius: 10,
  padding: 12
};

export const mono = {
  fontFamily: "ui-monospace, Menlo, Consolas, monospace",
  fontSize: 12,
  wordBreak: "break-all"
};

export function button(kind = "ghost", disabled = false) {
  const primary = kind === "primary";
  const color = kind === "danger" ? C.red : C.lime;
  return {
    background: primary ? C.lime : "transparent",
    color: primary ? "#101d20" : color,
    border: primary ? "none" : `1px solid ${color}`,
    borderRadius: 8,
    padding: "6px 12px",
    fontWeight: 600,
    fontSize: 13,
    cursor: disabled ? "not-allowed" : "pointer",
    opacity: disabled ? 0.4 : 1,
    display: "inline-block",
    whiteSpace: "nowrap",
    textDecoration: "none"
  };
}

export function fmtBytes(bytes) {
  if (bytes == null) return "—";
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(0)} MB`;
  return `${(bytes / 1024).toFixed(0)} KB`;
}

export const fmtPct = (v) => `${Number(v ?? 0).toFixed(1)}%`;
export const fmtCores = (percent) => `${(percent / 100).toFixed(2)} cores`;

export function fmtLeft(iso) {
  const ms = Date.parse(iso) - Date.now();
  if (ms <= 0) return "expiring";
  const min = Math.ceil(ms / 60000);
  return min >= 60 ? `${Math.floor(min / 60)}h ${min % 60}m left` : `${min} min left`;
}

export function Pill({ text, color }) {
  return (
    <span style={{
      fontSize: 12,
      color,
      border: `1px solid ${color}`,
      borderRadius: 999,
      padding: "2px 10px",
      whiteSpace: "nowrap"
    }}>
      {text}
    </span>
  );
}

export function Meter({ label, value, max, format }) {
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

export function Sparkline({ values }) {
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
