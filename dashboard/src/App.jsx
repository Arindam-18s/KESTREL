import { useCallback, useEffect, useMemo, useState } from "react";
import { T, Btn, StatusDot, Modal, Logo, field, mono, fmtBytes, fmtCores, uptime } from "./ui";
import Detail from "./Detail";

const SIZES = { mysql: "273 MB", python: "40 MB", node: "137 MB", postgres: "290 MB", flask: "not measured yet" };
const TTLS = [5, 30, 60, 240];
const GRID = "minmax(130px,0.9fr) minmax(180px,1.5fr) minmax(170px,1.2fr) 110px 120px 170px 110px";
const lbl = { display: "grid", gap: 6, fontSize: 12, color: T.muted };

const getJSON = (path) => fetch(`/api${path}`).then((r) => r.json());
const sendJSON = (method, path, body) =>
  fetch(`/api${path}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined
  }).then((r) => r.json());

const randomName = () => `app${Math.floor(1000 + Math.random() * 9000)}`;

const NAV = [
  { id: "containers", label: "Containers", glyph: "▣" },
  { id: "images", label: "Images", glyph: "◧" },
  { id: "templates", label: "Templates", glyph: "▤" }
];

export default function App() {
  const [view, setView] = useState("containers");
  const [sandboxes, setSandboxes] = useState([]);
  const [capacity, setCapacity] = useState(null);
  const [engines, setEngines] = useState([]);
  const [templates, setTemplates] = useState([]);
  const [online, setOnline] = useState(true);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState(null);
  const [runSpec, setRunSpec] = useState(null);
  const [toast, setToast] = useState(null);

  const load = useCallback(async () => {
    try {
      const [s, c] = await Promise.all([getJSON("/sandboxes"), getJSON("/capacity")]);
      setSandboxes(s.sandboxes ?? []);
      setCapacity(c.success ? c : null);
      setOnline(true);
    } catch {
      setOnline(false);
    }
  }, []);

  useEffect(() => {
    getJSON("/engines").then((d) => setEngines(d.engines ?? [])).catch(() => {});
    getJSON("/templates").then((d) => setTemplates(d.templates ?? [])).catch(() => {});
    load();
    const timer = setInterval(load, 2000);
    return () => clearInterval(timer);
  }, [load]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  const visible = useMemo(
    () => sandboxes.filter((s) => s.name.includes(query.trim().toLowerCase())),
    [sandboxes, query]
  );
  const selected = sandboxes.find((s) => s.id === selectedId) ?? null;
  const running = sandboxes.filter((s) => s.status === "ready").length;

  async function act(id, action, body) {
    const res = await sendJSON("POST", `/sandboxes/${id}/${action}`, body);
    if (!res.success) setToast({ kind: "error", text: res.error ?? "Request failed" });
    load();
    return res;
  }

  async function createSandbox(body) {
    const res = await sendJSON("POST", "/sandboxes", body);
    if (res.success) {
      setToast({ kind: "ok", text: `Starting ${body.name}` });
      setSelectedId(res.sandbox.id);
    }
    load();
    return res;
  }

  return (
    <div style={{ display: "flex", minHeight: "100vh", background: T.bg, color: T.text }}>
      <aside style={{
        width: 200, background: T.side, borderRight: `1px solid ${T.line}`,
        display: "flex", flexDirection: "column", padding: "18px 12px",
        position: "sticky", top: 0, height: "100vh"
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "4px 8px 22px" }}>
          <Logo size={30} />
          <strong style={{ letterSpacing: 1 }}>KESTREL</strong>
        </div>

        {NAV.map((n) => (
          <button key={n.id} onClick={() => setView(n.id)} style={{
            display: "flex", alignItems: "center", gap: 10,
            background: view === n.id ? T.raised : "transparent",
            color: view === n.id ? T.text : T.muted,
            border: "none", borderRadius: 8, padding: "9px 10px", cursor: "pointer",
            fontSize: 14, textAlign: "left", marginBottom: 4
          }}>
            <span style={{ color: T.blue }}>{n.glyph}</span>
            {n.label}
          </button>
        ))}

        <div style={{ marginTop: "auto", padding: 8, fontSize: 12, color: online ? T.green : T.red }}>
          ● {online ? "Runtime connected" : "Runtime offline"}
        </div>
      </aside>

      <main style={{ flex: 1, minWidth: 0 }}>
        <Banner
          capacity={capacity}
          running={running}
          total={sandboxes.length}
          onRun={() => setRunSpec({ engine: engines[0]?.id ?? "mysql", template: null })}
        />

        <div style={{ padding: "0 28px 48px" }}>
          {!online && (
            <p style={{ color: T.red, marginTop: 20 }}>
              Cannot reach the backend on port 3001. Start it in terminal 1 with: cd backend &amp;&amp; node server.js
            </p>
          )}

          {view === "containers" && (
            <>
              <div style={{ display: "flex", gap: 12, alignItems: "center", margin: "22px 0 14px" }}>
                <input
                  placeholder="Search environments"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  style={{ ...field, maxWidth: 320 }}
                />
                <span style={{ color: T.muted, fontSize: 13 }}>{visible.length} shown</span>
              </div>

              <div style={{ border: `1px solid ${T.line}`, borderRadius: 10, overflow: "hidden", background: T.surface }}>
                <div style={{
                  display: "grid", gridTemplateColumns: GRID, padding: "10px 16px", fontSize: 11,
                  color: T.muted, textTransform: "uppercase", letterSpacing: 1,
                  borderBottom: `1px solid ${T.line}`, background: T.raised
                }}>
                  <span>Status</span><span>Name</span><span>Image</span><span>Ports</span>
                  <span>Uptime</span><span>Usage</span><span></span>
                </div>

                {visible.length === 0 && (
                  <div style={{ padding: 28, color: T.muted, fontSize: 14 }}>
                    No environments yet. Click "New environment" to start one.
                  </div>
                )}

                {visible.map((sb) => (
                  <div key={sb.id} onClick={() => setSelectedId(sb.id)} style={{
                    display: "grid", gridTemplateColumns: GRID, alignItems: "center",
                    padding: "12px 16px", borderBottom: `1px solid ${T.line}`, cursor: "pointer",
                    background: selectedId === sb.id ? T.raised : "transparent", fontSize: 13
                  }}>
                    <StatusDot status={sb.status} />
                    <div>
                      <div style={{ fontWeight: 700 }}>{sb.name}</div>
                      <div style={{ ...mono, color: T.muted, marginTop: 2 }}>{sb.id.slice(0, 12)}</div>
                    </div>
                    <div>
                      <div>{sb.label}</div>
                      <div style={{ color: T.muted, fontSize: 12, marginTop: 2 }}>
                        {sb.template ? `${sb.template} template` : sb.kind}
                      </div>
                    </div>
                    <div style={mono}>{sb.hostPort} → {sb.containerPort}</div>
                    <div style={{ color: T.muted }}>{uptime(sb.createdAt)}</div>
                    <div style={{ fontSize: 12, color: T.muted, lineHeight: 1.6 }}>
                      <div>CPU {Number(sb.stats?.cpuPercent ?? 0).toFixed(1)}%</div>
                      <div>Mem {fmtBytes(sb.stats?.anonBytes)}</div>
                    </div>
                    <div style={{ textAlign: "right" }}>
                      {sb.status !== "stopping" && (
                        <Btn small kind="danger" onClick={(e) => { e.stopPropagation(); act(sb.id, "stop"); }}>
                          Stop
                        </Btn>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}

          {view === "images" && (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(280px,1fr))", gap: 14, marginTop: 22 }}>
              {engines.length === 0 && <p style={{ color: T.muted }}>No engines found. Is the backend running?</p>}
              {engines.map((e) => {
                const count = sandboxes.filter((s) => s.engine === e.id && s.status === "ready").length;
                return (
                  <div key={e.id} style={{ background: T.surface, border: `1px solid ${T.line}`, borderRadius: 12, padding: 18 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                      <strong style={{ fontSize: 16 }}>{e.label}</strong>
                      <span style={{ fontSize: 11, color: T.muted, border: `1px solid ${T.line}`, borderRadius: 999, padding: "2px 8px" }}>
                        {e.kind}
                      </span>
                    </div>
                    <div style={{ ...mono, color: T.muted, marginTop: 8 }}>{e.id}</div>
                    <div style={{ marginTop: 14, fontSize: 13, color: T.muted }}>
                      On disk {SIZES[e.id] ?? "—"} · extracted and trimmed
                    </div>
                    <div style={{ marginTop: 6, fontSize: 13, color: T.muted }}>{count} running</div>
                    <div style={{ marginTop: 16 }}>
                      <Btn kind="primary" onClick={() => setRunSpec({ engine: e.id, template: null })}>Run</Btn>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {view === "templates" && (
            <div style={{ display: "grid", gap: 10, marginTop: 22 }}>
              {templates.length === 0 && <p style={{ color: T.muted }}>No templates found in the templates folder.</p>}
              {templates.map((t) => (
                <div key={`${t.engine}-${t.name}`} style={{
                  display: "flex", justifyContent: "space-between", alignItems: "center", gap: 16,
                  background: T.surface, border: `1px solid ${T.line}`, borderRadius: 12, padding: 16
                }}>
                  <div>
                    <div style={{ fontWeight: 700 }}>{t.name}</div>
                    <div style={{ color: T.muted, fontSize: 13, marginTop: 4 }}>{t.engine} · {t.description}</div>
                  </div>
                  <Btn kind="primary" onClick={() => setRunSpec({ engine: t.engine, template: t.name })}>
                    Start with this
                  </Btn>
                </div>
              ))}
            </div>
          )}
        </div>
      </main>

      {selected && <Detail sb={selected} act={act} onClose={() => setSelectedId(null)} />}

      {runSpec && (
        <RunDialog
          engines={engines}
          templates={templates}
          initial={runSpec}
          onClose={() => setRunSpec(null)}
          onCreate={createSandbox}
          databases={sandboxes.filter((x) => x.kind === "database" && x.status === "ready")}
        />
      )}

      {toast && (
        <div style={{
          position: "fixed", bottom: 22, left: "50%", transform: "translateX(-50%)",
          background: T.raised, border: `1px solid ${toast.kind === "error" ? T.red : T.green}`,
          color: toast.kind === "error" ? T.red : T.text, borderRadius: 10,
          padding: "10px 16px", fontSize: 13, zIndex: 60, boxShadow: "0 12px 30px rgba(0,0,0,0.4)"
        }}>
          {toast.text}
        </div>
      )}
    </div>
  );
}

function Banner({ capacity, running, total, onRun }) {
  const host = capacity?.host;
  const tiles = [
    ["Running", `${running} of ${total}`],
    ["CPU reserved", capacity ? `${fmtCores(capacity.reserved.cpuPercent)} of ${host.cpus}` : "—"],
    ["Memory reserved", capacity ? `${fmtBytes(capacity.reserved.memoryBytes)} of ${fmtBytes(host.memoryBytes)}` : "—"],
    ["Memory in use", capacity ? fmtBytes(capacity.used.memoryBytes) : "—"]
  ];
  return (
    <header style={{
      background: "linear-gradient(120deg,#1b1436 0%,#2a1a52 50%,#12102a 100%)",
      borderBottom: `1px solid ${T.line}`, padding: "18px 28px"
    }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 20, flexWrap: "wrap" }}>
        <div>
          <div style={{ fontSize: 11, letterSpacing: 2.5, color: T.brand, fontWeight: 700 }}>KESTREL RUNTIME</div>
          <div style={{ fontSize: 22, fontWeight: 700, marginTop: 4 }}>Disposable environments, on your machine</div>
          <div style={{ color: T.muted, fontSize: 13, marginTop: 4 }}>
            Isolated databases and web servers, each with its own limits, network, and expiry.
          </div>
        </div>
        <Btn kind="brand" onClick={onRun}>+ New environment</Btn>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(150px,1fr))", gap: 10, marginTop: 14 }}>
        {tiles.map(([k, v]) => (
          <div key={k} style={{ background: "#16122acc", border: `1px solid ${T.line}`, borderRadius: 10, padding: "9px 12px" }}>
            <div style={{ fontSize: 10, color: T.muted, textTransform: "uppercase", letterSpacing: 1 }}>{k}</div>
            <div style={{ fontSize: 15, fontWeight: 700, marginTop: 3 }}>{v}</div>
          </div>
        ))}
      </div>
    </header>
  );
}

function RunDialog({ engines, templates: allTemplates, initial, onClose, onCreate }) {
  const [engine, setEngine] = useState(initial.engine);
  const templates = allTemplates.filter((t) => t.engine === engine);
  const [template, setTemplate] = useState(initial.template ?? templates[0]?.name ?? "shop");
  const [name, setName] = useState(randomName);
  const [ttl, setTtl] = useState(60);
  const [workspace, setWorkspace] = useState("");
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const eng = engines.find((e) => e.id === engine);
  const isWorkbench = engine === "datascience";

  async function submit(ev) {
    ev?.preventDefault?.();
    setBusy(true);
    setError(null);
    const body = { engine, name: name.trim().toLowerCase(), ttlMinutes: ttl };
    if (eng?.templates) body.template = template;
    if (isWorkbench) body.workspace = workspace.trim();
    const res = await onCreate(body);
    setBusy(false);
    if (res.success) onClose();
    else setError(res.error);
  }

  return (
    <Modal title="New environment" onClose={onClose}>
      <form onSubmit={submit} style={{ display: "grid", gap: 14 }}>
        <label style={lbl}>
          Engine
          <select value={engine} onChange={(e) => setEngine(e.target.value)} style={field}>
            {engines.map((e) => <option key={e.id} value={e.id}>{e.label}</option>)}
          </select>
        </label>

        <label style={lbl}>
          Name (letters and digits, starting with a letter)
          <input value={name} onChange={(e) => setName(e.target.value)} style={field} />
        </label>

        {eng?.templates && (
          <label style={lbl}>
            Seed template
            <select value={template} onChange={(e) => setTemplate(e.target.value)} style={field}>
              {templates.map((t) => (
                <option key={t.name} value={t.name}>{t.name} · {t.description}</option>
              ))}
            </select>
          </label>
        )}

        {isWorkbench && (
          <>
            <label style={lbl}>
              Your folder (where code and results are saved)
              <input
                value={workspace}
                onChange={(e) => setWorkspace(e.target.value)}
                placeholder="/home/you/notebooks"
                style={field}
              />
            </label>
            <div style={{ fontSize: 12, color: T.muted, lineHeight: 1.5 }}>
              numpy, pandas and matplotlib are preinstalled. Files saved in this folder stay there
              after the sandbox is deleted. Use a /mnt/c/... path to work in a Windows folder.
            </div>
          </>
        )}

        <label style={lbl}>
          Expires after
          <select value={ttl} onChange={(e) => setTtl(Number(e.target.value))} style={field}>
            {TTLS.map((m) => (
              <option key={m} value={m}>{m >= 60 ? `${m / 60} hour${m > 60 ? "s" : ""}` : `${m} minutes`}</option>
            ))}
          </select>
        </label>

        {error && <div style={{ color: T.red, fontSize: 13 }}>{error}</div>}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn kind="primary" disabled={busy || !name || (isWorkbench && !workspace.trim())} onClick={submit}>
            {busy ? "Starting…" : "Run"}
          </Btn>
        </div>
      </form>
    </Modal>
  );
}
