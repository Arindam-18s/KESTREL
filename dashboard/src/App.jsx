import { useEffect, useState } from "react";
import {
  Activity, Box, Cpu, MemoryStick, Network, Plus,
  Search, Settings, Terminal, Play, Square,
  ArrowUpRight, Zap, X, Server, Command,
  ChevronRight, CircleCheck, Gauge, Layers,
  Radio, Clock3, MoreHorizontal
} from "lucide-react";

const initialContainers = [
  { id: "kst-001", name: "frontend-app", image: "nginx:alpine", status: "Running", cpu: "12.4%", memory: "84 MB", limit: "256 MB", color: "blue" },
  { id: "kst-002", name: "api-server", image: "node:22-alpine", status: "Running", cpu: "24.8%", memory: "142 MB", limit: "512 MB", color: "purple" },
  { id: "kst-003", name: "worker-service", image: "busybox:latest", status: "Stopped", cpu: "0%", memory: "0 MB", limit: "128 MB", color: "orange" },
];

function BackendStatus() {
  const [online, setOnline] = useState(false);

  useEffect(() => {
    const checkBackend = async () => {
      try {
        const response = await fetch("/api/health");
        const data = await response.json();

        setOnline(data.status === "online" && data.runtime);
      } catch {
        setOnline(false);
      }
    };

    checkBackend();

    const interval = setInterval(checkBackend, 5000);
    return () => clearInterval(interval);
  }, []);

  return (
    <div className={`backend-status ${online ? "online" : "offline"}`}>
      <span className="status-dot" />
      {online ? "Runtime Connected" : "Runtime Offline"}
    </div>
  );
}

function App() {
  const [containers, setContainers] = useState(initialContainers);
  const [showModal, setShowModal] = useState(false);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState("Overview");
  const [form, setForm] = useState({
    name: "", image: "busybox:latest",
    memory: "128", cpu: "50", pids: "32"
  });

  const running = containers.filter(c => c.status === "Running").length;

  const visible = containers.filter(c =>
    c.name.toLowerCase().includes(search.toLowerCase())
  );

  function toggle(id) {
    setContainers(old => old.map(c =>
      c.id === id
        ? { ...c, status: c.status === "Running" ? "Stopped" : "Running" }
        : c
    ));
  }

  function create(e) {
    e.preventDefault();

    setContainers(old => [{
      id: `kst-${Date.now().toString().slice(-5)}`,
      name: form.name,
      image: form.image,
      status: "Running",
      cpu: "0%",
      memory: "0 MB",
      limit: `${form.memory} MB`,
      color: "green",
      config: { ...form }
    }, ...old]);

    setShowModal(false);
    setForm({ name: "", image: "busybox:latest", memory: "128", cpu: "50", pids: "32" });
  }

  return (
    <div className="flightdeck">

      {/* HEADER */}
      <header className="top-header">
        <div className="brand">
          <div className="brand-mark"><Command size={22}/></div>
          <div>
            <h2>KESTREL<span>.</span></h2>
            <small>FLIGHT DECK / 01</small>
          </div>
        </div>

        <nav className="top-nav">
          {["Overview", "Workloads", "Networking", "Terminal"].map(item => (
            <button
              key={item}
              className={page === item ? "nav-active" : ""}
              onClick={() => setPage(item)}
            >
              {item}
            </button>
          ))}
        </nav>

        <div className="header-right">
          <BackendStatus />
          <span className="connection"><i/> ENGINE ONLINE</span>
          <button className="settings-button" onClick={() => setPage("Settings")}>
            <Settings size={18}/>
          </button>
        </div>
      </header>

      <main className="flight-content">

        {/* HERO */}
        <section className="hero">
          <div className="hero-copy">
            <div className="overline"><span/> SYSTEM OVERVIEW / DEC 2026</div>
            <h1>Orchestrate<br/>without <em>limits.</em></h1>
            <p>
              Your workloads. Your resources. Your rules.
              A unified control surface for isolated Linux environments.
            </p>

            <button className="launch-button" onClick={() => setShowModal(true)}>
              <Plus size={18}/> Launch workload
            </button>
          </div>

          <div className="hero-visual">
            <div className="orbit orbit-one"/>
            <div className="orbit orbit-two"/>
            <div className="orbit orbit-three"/>
            <div className="core">
              <Command size={38}/>
              <span>KESTREL</span>
            </div>
            <div className="orbit-label label-one">ISOLATION ACTIVE</div>
            <div className="orbit-label label-two">LINUX KERNEL</div>
            <div className="orbit-label label-three">RESOURCE CONTROL</div>
          </div>
        </section>

        {/* SYSTEM STRIP */}
        <section className="system-strip">
          <div className="system-title">
            <span className="live-dot"/> LIVE SYSTEM TELEMETRY
          </div>
          <div className="system-data">
            <span>HOST <strong>WSL2 / UBUNTU</strong></span>
            <span>KERNEL <strong>LINUX</strong></span>
            <span>RUNTIME <strong>KESTREL v0.1.0</strong></span>
          </div>
        </section>

        {/* METRICS */}
        <section className="metrics">
          <div className="metric-card metric-dark">
            <div className="metric-heading">
              <span>ACTIVE WORKLOADS</span><Box size={18}/>
            </div>
            <div className="metric-number">{String(running).padStart(2, "0")}<small> / {containers.length}</small></div>
            <div className="metric-foot"><span className="live-dot"/> Instances currently running</div>
          </div>

          <div className="metric-card">
            <div className="metric-heading"><span>CPU ALLOCATION</span><Cpu size={18}/></div>
            <div className="metric-number">37.2<small>%</small></div>
            <div className="metric-bar"><i style={{width:"37.2%"}}/></div>
            <div className="metric-foot">Configured CPU capacity</div>
          </div>

          <div className="metric-card">
            <div className="metric-heading"><span>MEMORY CONSUMPTION</span><MemoryStick size={18}/></div>
            <div className="metric-number">226<small> MB</small></div>
            <div className="metric-bar purple-bar"><i style={{width:"29.4%"}}/></div>
            <div className="metric-foot">Of 768 MB configured capacity</div>
          </div>

          <div className="metric-card">
            <div className="metric-heading"><span>NETWORK THROUGHPUT</span><Network size={18}/></div>
            <div className="metric-number">4.0<small> MB/s</small></div>
            <div className="network-wave">〰〰〰〰〰〰〰</div>
            <div className="metric-foot">Combined traffic · Demo data</div>
          </div>
        </section>

        {/* WORKLOADS */}
        <section className="workload-section">
          <div className="section-top">
            <div>
              <div className="overline">YOUR ENVIRONMENTS</div>
              <h2>Workload registry<span>.</span></h2>
              <p>Individual application environments managed by KESTREL.</p>
            </div>

            <div className="registry-actions">
              <div className="registry-search">
                <Search size={16}/>
                <input
                  placeholder="Find workload..."
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                />
              </div>
              <button className="add-button" onClick={() => setShowModal(true)}>
                <Plus size={17}/>
              </button>
            </div>
          </div>

          <div className="workload-grid">
            {visible.map((c, index) => (
              <article className={`workload-card ${c.color}`} key={c.id}>
                <div className="card-top">
                  <div className="workload-symbol"><Box size={22}/></div>
                  <button className="more-button"><MoreHorizontal size={19}/></button>
                </div>

                <div className="workload-status">
                  <span className={`status-indicator ${c.status === "Running" ? "is-running" : ""}`}/>
                  {c.status.toUpperCase()}
                  <span className="workload-id">{c.id}</span>
                </div>

                <h3>{c.name}</h3>
                <p className="image-name">{c.image}</p>

                <div className="card-divider"/>

                <div className="card-resources">
                  <div>
                    <span>CPU</span>
                    <strong>{c.cpu}</strong>
                  </div>
                  <div>
                    <span>MEMORY</span>
                    <strong>{c.memory}</strong>
                  </div>
                  <div>
                    <span>LIMIT</span>
                    <strong>{c.limit}</strong>
                  </div>
                </div>

                <button className="workload-control" onClick={() => toggle(c.id)}>
                  {c.status === "Running" ? <><Square size={14}/> Stop workload</> : <><Play size={14}/> Start workload</>}
                  <ArrowUpRight size={15}/>
                </button>
              </article>
            ))}
          </div>
        </section>

        {/* LOWER AREA */}
        <section className="lower-grid">
          <div className="isolation-panel">
            <div className="overline">KERNEL CAPABILITIES</div>
            <h2>Isolation, by design.</h2>
            <p>KESTREL uses native Linux primitives to create controlled execution environments.</p>

            <div className="capability-list">
              <div><Layers size={17}/><span>Namespaces</span><strong>ACTIVE</strong></div>
              <div><Gauge size={17}/><span>cgroups v2</span><strong>ACTIVE</strong></div>
              <div><Network size={17}/><span>Network isolation</span><strong>ACTIVE</strong></div>
            </div>
          </div>

          <div className="activity-panel">
            <div className="activity-heading">
              <div>
                <div className="overline">RUNTIME EVENTS</div>
                <h2>Activity stream</h2>
              </div>
              <Activity size={19}/>
            </div>

            <div className="event">
              <span className="event-icon"><CircleCheck size={16}/></span>
              <div><strong>Runtime initialized</strong><small>KESTREL engine ready</small></div>
              <time>NOW</time>
            </div>
            <div className="event">
              <span className="event-icon"><Radio size={16}/></span>
              <div><strong>Network namespace active</strong><small>Isolated network stack created</small></div>
              <time>RECENT</time>
            </div>
            <div className="event">
              <span className="event-icon"><Zap size={16}/></span>
              <div><strong>Resource controllers loaded</strong><small>Memory · CPU · PIDs</small></div>
              <time>RECENT</time>
            </div>
          </div>
        </section>

        <footer className="flight-footer">
          <span>KESTREL / ENGINEERING THE ISOLATION LAYER</span>
          <span>BUILT WITH C & LINUX KERNEL PRIMITIVES</span>
        </footer>
      </main>

      {/* CREATE MODAL */}
      {showModal && (
        <div className="modal-overlay" onClick={() => setShowModal(false)}>
          <div className="create-modal" onClick={e => e.stopPropagation()}>
            <div className="modal-top">
              <div>
                <div className="overline">NEW ENVIRONMENT</div>
                <h2>Launch workload<span>.</span></h2>
                <p>Define the execution parameters for your new instance.</p>
              </div>
              <button className="close-button" onClick={() => setShowModal(false)}><X/></button>
            </div>

            <form onSubmit={create}>
              <label>WORKLOAD NAME
                <input required placeholder="e.g. image-processor" value={form.name}
                  onChange={e => setForm({...form, name:e.target.value})}/>
              </label>

              <label>APPLICATION
                <select value={form.image} onChange={e => setForm({...form, image:e.target.value})}>
                  <option value="busybox:latest">BusyBox · Lightweight shell</option>
                  <option value="nginx:alpine">Nginx · Web server (planned)</option>
                  <option value="node:22-alpine">Node.js · Application (planned)</option>
                </select>
              </label>

              <div className="overline form-overline">RESOURCE BOUNDARIES</div>
              <div className="form-fields">
                <label>MEMORY (MB)<input type="number" min="16" required value={form.memory} onChange={e => setForm({...form,memory:e.target.value})}/></label>
                <label>CPU (%)<input type="number" min="1" max="100" required value={form.cpu} onChange={e => setForm({...form,cpu:e.target.value})}/></label>
                <label>MAX PIDS<input type="number" min="1" required value={form.pids} onChange={e => setForm({...form,pids:e.target.value})}/></label>
              </div>

              <div className="modal-actions">
                <button type="button" className="cancel-button" onClick={() => setShowModal(false)}>Cancel</button>
                <button className="launch-button"><Plus size={17}/> Create instance</button>
              </div>
              <p className="demo-warning">Demo mode · This creates a local UI entry, not a real Linux container.</p>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;