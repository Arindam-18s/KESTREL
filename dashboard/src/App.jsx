import { useCallback, useEffect, useState } from "react";
import Sandbox, { fmtBytes } from "./Sandbox";

const C = { panel: "#14262a", line: "#2b4a50", lime: "#b8d94b", amber: "#f0c24b", red: "#ff6b6b", dark: "#0d1a1d" };
const TTL_OPTIONS = [5, 30, 60, 240];

const api = (path, options) => fetch(`/api${path}`, options).then((r) => r.json());

const panel = { background: C.panel, border: `1px solid ${C.line}`, borderRadius: 14, padding: 18 };

const fmtCores = (percent) => `${(percent / 100).toFixed(2)} cores`;

function Bar({ label, total, used, reserved, format }) {
  const safeTotal = total || 1;
  const usedPct = Math.min(100, (used / safeTotal) * 100);
  const reservedPct = Math.min(100 - usedPct, (Math.max(0, reserved - used) / safeTotal) * 100);
  const free = Math.max(0, safeTotal - reserved);
  return (
    <div style={{ marginBottom: 14 }}>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 14 }}>
        <strong>{label}</strong>
        <span style={{ color: C.lime }}>{format(free)} free for new sandboxes</span>
      </div>
      <div style={{ display: "flex", height: 12, borderRadius: 6, overflow: "hidden", marginTop: 8, background: C.dark }}>
        <div style={{ width: `${usedPct}%`, background: C.lime }} />
        <div style={{ width: `${reservedPct}%`, background: C.amber }} />
      </div>
      <div style={{ fontSize: 12, opacity: 0.7, marginTop: 6 }}>
        in use {format(used)} · reserved but idle {format(Math.max(0, reserved - used))} · host total {format(safeTotal)}
      </div>
    </div>
  );
}

export default function App() {
  const [sandboxes, setSandboxes] = useState([]);
  const [templates, setTemplates] = useState([]);
  const [capacity, setCapacity] = useState(null);
  const [online, setOnline] = useState(true);
  const [name, setName] = useState("");
  const [template, setTemplate] = useState("");
  const [ttl, setTtl] = useState(60);
  const [formMessage, setFormMessage] = useState(null);
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    try {
      const [s, c] = await Promise.all([api("/sandboxes"), api("/capacity")]);
      setSandboxes(s.sandboxes ?? []);
      setCapacity(c.success ? c : null);
      setOnline(true);
    } catch {
      setOnline(false);
    }
  }, []);

  useEffect(() => {
    api("/templates")
      .then((t) => {
        setTemplates(t.templates ?? []);
        setTemplate((current) => current || t.templates?.[0]?.name || "");
      })
      .catch(() => {});
    load();
    const timer = setInterval(load, 2000);
    return () => clearInterval(timer);
  }, [load]);

  async function create(e) {
    e.preventDefault();
    setCreating(true);
    setFormMessage(null);
    try {
      const res = await api("/sandboxes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, template, ttlMinutes: ttl })
      });
      if (res.success) setName("");
      else setFormMessage(res.error);
      load();
    } catch {
      setFormMessage("Request failed");
    } finally {
      setCreating(false);
    }
  }

  const input = {
    background: C.dark,
    color: "#e8f0d0",
    border: `1px solid ${C.line}`,
    borderRadius: 8,
    padding: "8px 10px",
    fontSize: 14
  };

  return (
    <main style={{ maxWidth: 1120, margin: "0 auto", padding: 24 }}>
      <header style={{ marginBottom: 20 }}>
        <h1 style={{ color: C.lime, margin: 0 }}>KESTREL · MySQL sandboxes</h1>
        <p style={{ opacity: 0.7, margin: "6px 0 0" }}>
          Disposable, isolated MySQL databases. Each has its own login, memory limit, and expiry.
        </p>
      </header>

      {!online && <p style={{ color: C.red }}>Cannot reach the KESTREL backend on port 3001.</p>}

      <form onSubmit={create} style={{ ...panel, display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end", marginBottom: 20 }}>
        <label style={{ fontSize: 13 }}>
          Name<br />
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="orders-test"
            style={{ ...input, width: 180 }}
          />
        </label>
        <label style={{ fontSize: 13 }}>
          Template<br />
          <select value={template} onChange={(e) => setTemplate(e.target.value)} style={{ ...input, width: 300 }}>
            {templates.map((t) => (
              <option key={t.name} value={t.name}>
                {t.name}: {t.description}
              </option>
            ))}
          </select>
        </label>
        <label style={{ fontSize: 13 }}>
          Expires after<br />
          <select value={ttl} onChange={(e) => setTtl(Number(e.target.value))} style={{ ...input, width: 120 }}>
            {TTL_OPTIONS.map((m) => (
              <option key={m} value={m}>{m >= 60 ? `${m / 60} h` : `${m} min`}</option>
            ))}
          </select>
        </label>
        <button
          type="submit"
          disabled={creating || !name || !template}
          style={{
            background: C.lime,
            color: "#101d20",
            border: "none",
            borderRadius: 8,
            padding: "9px 16px",
            fontWeight: 700,
            cursor: "pointer"
          }}
        >
          {creating ? "Creating…" : "Create sandbox"}
        </button>
        {formMessage && <div style={{ width: "100%", color: C.red, fontSize: 13 }}>{formMessage}</div>}
      </form>

      {capacity && (
        <div style={{ ...panel, marginBottom: 20 }}>
          <div style={{ fontSize: 13, opacity: 0.7, marginBottom: 12 }}>
            Host capacity · {capacity.sandboxes} running sandboxes
          </div>
          <Bar
            label="CPU"
            total={capacity.host.cpus * 100}
            used={capacity.used.cpuPercent}
            reserved={capacity.reserved.cpuPercent}
            format={fmtCores}
          />
          <Bar
            label="Memory"
            total={capacity.host.memoryBytes}
            used={capacity.used.memoryBytes}
            reserved={capacity.reserved.memoryBytes}
            format={fmtBytes}
          />
        </div>
      )}

      {sandboxes.length === 0 ? (
        <p style={{ opacity: 0.7 }}>
          No sandboxes yet. Create one above. It takes about 10 to 60 seconds to start.
        </p>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(420px, 1fr))", gap: 16 }}>
          {sandboxes.map((sb) => (
            <Sandbox key={sb.id} sb={sb} onChanged={load} />
          ))}
        </div>
      )}
    </main>
  );
}
