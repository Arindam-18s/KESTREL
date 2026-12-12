import { useCallback, useEffect, useState } from "react";
import Sandbox from "./Sandbox";
import { C, panel, button, fmtBytes, fmtCores, Pill } from "./ui";

const api = (path, options) => fetch(`/api${path}`, options).then((r) => r.json());
const TTL_OPTIONS = [5, 30, 60, 240];

function Bar({ label, total, used, reserved, format }) {
  const t = total || 1;
  const usedPct = Math.min(100, (used / t) * 100);
  const reservedPct = Math.min(100 - usedPct, (Math.max(0, reserved - used) / t) * 100);
  const free = Math.max(0, t - reserved);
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
        in use {format(used)} · reserved but idle {format(Math.max(0, reserved - used))} · host total {format(t)}
      </div>
    </div>
  );
}

const input = {
  background: C.dark,
  color: C.ink,
  border: `1px solid ${C.line}`,
  borderRadius: 8,
  padding: "8px 10px",
  fontSize: 14
};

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
  const [note, setNote] = useState(null);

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
        setTemplate((cur) => cur || t.templates?.[0]?.name || "");
      })
      .catch(() => {});
    load();
    const timer = setInterval(load, 2000);
    return () => clearInterval(timer);
  }, [load]);

  async function createSandbox(body) {
    setFormMessage(null);
    const res = await api("/sandboxes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    if (!res.success) setFormMessage(res.error);
    load();
    return res;
  }

  async function submit(e) {
    e.preventDefault();
    setCreating(true);
    try {
      const res = await createSandbox({ name, template, ttlMinutes: ttl });
      if (res.success) setName("");
    } catch {
      setFormMessage("Request failed");
    } finally {
      setCreating(false);
    }
  }

  async function quickLaunch(t) {
    const base = t.name.replace(/[^a-z0-9]/g, "").slice(0, 10);
    const suffix = Math.floor(1000 + Math.random() * 9000);
    setNote(null);
    try {
      await createSandbox({ name: `${base}${suffix}`, template: t.name, ttlMinutes: ttl });
    } catch {
      setFormMessage("Request failed");
    }
  }

  async function rightSizeAll() {
    const ready = sandboxes.filter((s) => s.status === "ready");
    let ok = 0;
    for (const s of ready) {
      const r = await api(`/sandboxes/${s.id}/right-size`, { method: "POST" });
      if (r.success) ok++;
    }
    setNote(`Right-sized ${ok} of ${ready.length} ready sandboxes`);
    load();
  }

  const readyCount = sandboxes.filter((s) => s.status === "ready").length;

  return (
    <main style={{ maxWidth: 1180, margin: "0 auto", padding: 24 }}>
      <header style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 16, flexWrap: "wrap", marginBottom: 22 }}>
        <div>
          <h1 style={{ color: C.lime, margin: 0, fontSize: 30 }}>KESTREL Flight Deck</h1>
          <p style={{ opacity: 0.7, margin: "6px 0 0" }}>
            Disposable, seeded MySQL databases for local projects. Each has its own login, limits, and expiry.
          </p>
        </div>
        <Pill text={online ? "Runtime connected" : "Runtime offline"} color={online ? C.lime : C.red} />
      </header>

      {!online && (
        <p style={{ color: C.red }}>
          Cannot reach the backend on port 3001. Start it in Terminal 1 with: cd backend && sudo $(which node) server.js
        </p>
      )}

      <section style={{ ...panel, marginBottom: 18 }}>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 14 }}>
          {templates.map((t) => (
            <button key={t.name} style={button("ghost", creating)} disabled={creating} onClick={() => quickLaunch(t)}>
              + {t.name}
            </button>
          ))}
          <button
            style={button("primary", readyCount === 0)}
            disabled={readyCount === 0}
            onClick={rightSizeAll}
          >
            Right-size everything
          </button>
          {note && <span style={{ alignSelf: "center", color: C.lime, fontSize: 13 }}>{note}</span>}
        </div>

        <form onSubmit={submit} style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
          <label style={{ fontSize: 13 }}>
            Name<br />
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="orders-test" style={{ ...input, width: 180 }} />
          </label>
          <label style={{ fontSize: 13 }}>
            Template<br />
            <select value={template} onChange={(e) => setTemplate(e.target.value)} style={{ ...input, width: 300 }}>
              {templates.map((t) => (
                <option key={t.name} value={t.name}>{t.name}: {t.description}</option>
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
          <button type="submit" disabled={creating || !name || !template} style={{ ...button("primary", creating || !name || !template), padding: "9px 16px" }}>
            {creating ? "Creating…" : "Create sandbox"}
          </button>
          {formMessage && <div style={{ width: "100%", color: C.red, fontSize: 13 }}>{formMessage}</div>}
        </form>
      </section>

      {capacity && (
        <section style={{ ...panel, marginBottom: 18 }}>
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
        </section>
      )}

      {sandboxes.length === 0 ? (
        <p style={{ opacity: 0.7 }}>
          No sandboxes yet. Pick a template above. A sandbox is ready in about 10 to 60 seconds.
        </p>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(440px, 1fr))", gap: 16 }}>
          {sandboxes.map((sb) => (
            <Sandbox key={sb.id} sb={sb} onChanged={load} />
          ))}
        </div>
      )}

      <section style={{ ...panel, marginTop: 24 }}>
        <h3 style={{ color: C.lime, marginTop: 0 }}>Using a sandbox in a project</h3>
        <p style={{ opacity: 0.8, fontSize: 14, lineHeight: 1.5 }}>
          Copy the JDBC URL from a ready sandbox into your app's config. Each sandbox has its own login, and that login
          can only see its own database. The database is deleted when the sandbox expires or you stop it, so export it
          first if you want to keep it.
        </p>
      </section>
    </main>
  );
}
