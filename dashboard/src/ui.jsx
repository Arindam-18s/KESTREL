export const T = {
  bg: "#f4f5fb",
  side: "#ffffff",
  surface: "#ffffff",
  raised: "#f0f1fa",
  line: "#e2e5f1",
  text: "#1e2340",
  muted: "#6b7394",
  brand: "#7c5cff",
  blue: "#5b6cff",
  green: "#16a34a",
  amber: "#d97706",
  red: "#dc2626"
};

export const mono = {
  fontFamily: "ui-monospace, Menlo, Consolas, monospace",
  fontSize: 12,
  wordBreak: "break-all"
};

export const field = {
  width: "100%",
  background: T.bg,
  color: T.text,
  border: `1px solid ${T.line}`,
  borderRadius: 6,
  padding: "9px 10px",
  fontSize: 13,
  boxSizing: "border-box"
};

export const fmtBytes = (b) => {
  if (b == null) return "—";
  if (b >= 1024 ** 3) return `${(b / 1024 ** 3).toFixed(2)} GB`;
  if (b >= 1024 ** 2) return `${(b / 1024 ** 2).toFixed(0)} MB`;
  return `${(b / 1024).toFixed(0)} KB`;
};

export const fmtPct = (v) => `${Number(v ?? 0).toFixed(1)}%`;
export const fmtCores = (percent) => `${(percent / 100).toFixed(2)} cores`;

export function uptime(iso) {
  const sec = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (sec < 60) return `${Math.floor(sec)}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m`;
  return `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m`;
}

export function remaining(iso) {
  const min = Math.ceil((Date.parse(iso) - Date.now()) / 60000);
  if (min <= 0) return "expiring";
  return min >= 60 ? `${Math.floor(min / 60)}h ${min % 60}m left` : `${min}m left`;
}

export function StatusDot({ status }) {
  const color = status === "ready" ? T.green : status === "stopping" ? T.red : T.amber;
  const label = status === "ready" ? "Running" : status === "stopping" ? "Stopping" : "Starting";
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 13 }}>
      <span style={{
        width: 9, height: 9, borderRadius: "50%", background: color,
        boxShadow: `0 0 0 3px ${color}33`
      }} />
      <span style={{ color }}>{label}</span>
    </span>
  );
}

export function Btn({ kind = "ghost", small = false, disabled = false, onClick, href, download, children, title }) {
  const palette = {
    primary: { bg: T.blue, fg: "#ffffff", bd: T.blue },
    brand: { bg: T.brand, fg: "#ffffff", bd: T.brand },
    ghost: { bg: "transparent", fg: T.text, bd: T.line },
    danger: { bg: "transparent", fg: T.red, bd: "#f3b4b4" }
  }[kind];

  const style = {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    background: palette.bg,
    color: palette.fg,
    border: `1px solid ${palette.bd}`,
    borderRadius: 6,
    padding: small ? "4px 10px" : "8px 14px",
    fontSize: small ? 12 : 13,
    fontWeight: 600,
    textDecoration: "none",
    cursor: disabled ? "not-allowed" : "pointer",
    opacity: disabled ? 0.45 : 1,
    whiteSpace: "nowrap"
  };

  if (href) {
    return (
      <a href={href} download={download} target={download ? undefined : "_blank"} rel="noreferrer" style={style} title={title}>
        {children}
      </a>
    );
  }
  return (
    <button type="button" disabled={disabled} onClick={onClick} style={style} title={title}>
      {children}
    </button>
  );
}

export function Meter({ label, value, max, format }) {
  const pct = max ? Math.min(100, ((value ?? 0) / max) * 100) : 0;
  const color = pct > 85 ? T.red : pct > 60 ? T.amber : T.brand;
  return (
    <div style={{ marginBottom: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, color: T.muted }}>
        <span>{label}</span>
        <span style={{ color: T.text }}>{format(value)} / {format(max)}</span>
      </div>
      <div style={{ height: 6, background: T.bg, borderRadius: 3, marginTop: 6, overflow: "hidden" }}>
        <div style={{ width: `${pct}%`, height: "100%", background: color }} />
      </div>
    </div>
  );
}

export function Modal({ title, onClose, children }) {
  return (
    <div onClick={onClose} style={{
      position: "fixed", inset: 0, background: "rgba(0,0,0,0.55)",
      display: "grid", placeItems: "center", zIndex: 50
    }}>
      <div onClick={(e) => e.stopPropagation()} style={{
        width: 480, maxWidth: "92vw", background: T.surface,
        border: `1px solid ${T.line}`, borderRadius: 12, padding: 22,
        boxShadow: "0 30px 80px rgba(0,0,0,0.5)"
      }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
          <strong style={{ fontSize: 16 }}>{title}</strong>
          <button onClick={onClose} style={{ background: "none", border: "none", color: T.muted, fontSize: 22, cursor: "pointer", lineHeight: 1 }}>×</button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Logo({ size = 32 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-label="KESTREL">
      <defs>
        <linearGradient id="kestrel-grad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={T.brand} />
          <stop offset="1" stopColor={T.blue} />
        </linearGradient>
      </defs>
      <rect width="40" height="40" rx="11" fill="url(#kestrel-grad)" />
      <path d="M8 26 C14 24 17 18 20 12 C23 18 26 24 32 26 C27 27 24 29 22 33 C21 30 19 29 17 29 C15 30 13 30 8 26 Z" fill="#ffffff" />
    </svg>
  );
}
