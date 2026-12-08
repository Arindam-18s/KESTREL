import Monitor from "./Monitor";
import { useEffect, useState } from "react";
import {
  Activity, Box, Cpu, MemoryStick, Network, Plus,
  Search, Settings, Play, Square, ArrowUpRight,
  Zap, X, Command, CircleCheck, Gauge, Layers,
  Radio, MoreHorizontal
} from "lucide-react";

function BackendStatus({ online }) {
  return (
    <div className={`backend-status ${online ? "online" : "offline"}`}>
      <span className="status-dot" />
      {online ? "Runtime Connected" : "Runtime Offline"}
    </div>
  );
}

function App() {
  const [containers, setContainers] = useState([]);
  const [backendOnline, setBackendOnline] = useState(false);
  const [showModal, setShowModal] = useState(false);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState("Overview");
  const [creating, setCreating] = useState(false);

  const [form, setForm] = useState({
    name: "",
    profile: "web-server"
  });

  // Active workload count
  const running = containers.filter(
    (c) => c.status === "running"
  ).length;

  // Search workloads
  const visible = containers.filter((c) =>
    c.name.toLowerCase().includes(search.toLowerCase())
  );

  // Fetch backend workloads and health
  const fetchWorkloads = async () => {
    try {
      const healthResponse = await fetch("/api/health");
      const health = await healthResponse.json();

      const online =
        health.status === "online" && health.runtime === true;

      setBackendOnline(online);

      if (!online) return;

      const response = await fetch("/api/workloads");
      const data = await response.json();

      if (data.success) {
        setContainers(
          data.workloads.map((workload) => ({
            ...workload,
            status: workload.status?.toLowerCase() || "stopped",
            image: workload.profile || "KESTREL workload",
            cpu: workload.cpu != null
              ? `${workload.cpu}%`
              : "—",
            memory: "—",
            limit: workload.memory || "—",
            color: "blue"
          }))
        );
      }
    } catch (error) {
      setBackendOnline(false);
      console.error("KESTREL API connection failed:", error);
    }
  };

  // Poll backend every 2 seconds
  useEffect(() => {
    fetchWorkloads();

    const interval = setInterval(fetchWorkloads, 2000);

    return () => clearInterval(interval);
  }, []);

  // Create workload
  const createWorkload = async (
    name = "Demo Worker",
    profile = "demo-worker"
  ) => {
    try {
      const response = await fetch("/api/workloads", {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          name,
          profile
        })
      });

      const data = await response.json();

      if (!response.ok || !data.success) {
        alert(data.error || "Failed to create workload");
        return false;
      }

      console.log("KESTREL workload launched:", data.workload);

      await fetchWorkloads();

      return true;
    } catch (error) {
      console.error("Workload creation failed:", error);
      alert("Could not connect to KESTREL backend");
      return false;
    }
  };

  // Stop or relaunch workload
  const toggle = async (id) => {
    const workload = containers.find(
      (item) => item.id === id
    );

    if (!workload) return;

    if (workload.status === "running") {
      try {
        const response = await fetch(
          `/api/workloads/${id}/stop`,
          { method: "POST" }
        );

        const data = await response.json();

        if (!response.ok || !data.success) {
          alert(data.error || "Failed to stop workload");
        }

        await fetchWorkloads();
      } catch (error) {
        console.error("Failed to stop workload:", error);
        alert("Could not stop workload");
      }
    } else {
      // Creates a new process using the same profile.
      await createWorkload(
        workload.name,
        workload.profile || "demo-worker"
      );
    }
  };

  // Create form submission
  const create = async (e) => {
    e.preventDefault();

    const name = form.name.trim();

    if (!name || creating) return;

    setCreating(true);

    const success = await createWorkload(
      name,
      form.profile
    );

    setCreating(false);

    if (success) {
      setShowModal(false);
      setForm({
        name: "",
        profile: "web-server"
      });
    }
  };

  return (
    <div className="flightdeck">

      {/* HEADER */}
      <header className="top-header">

        <div className="brand">
          <div className="brand-mark">
            <Command size={22} />
          </div>

          <div>
            <h2>KESTREL<span>.</span></h2>
            <small>FLIGHT DECK / 01</small>
          </div>
        </div>

        <nav className="top-nav">
          {["Overview", "Workloads", "Networking", "Terminal"].map(
            (item) => (
              <button
                key={item}
                className={page === item ? "nav-active" : ""}
                onClick={() => setPage(item)}
              >
                {item}
              </button>
            )
          )}
        </nav>

        <div className="header-right">
          <BackendStatus online={backendOnline} />

          <span className="connection">
            <i />
            {backendOnline ? "ENGINE ONLINE" : "ENGINE OFFLINE"}
          </span>

          <button
            className="settings-button"
            onClick={() => setPage("Settings")}
          >
            <Settings size={18} />
          </button>
        </div>

      </header>

      <main className="flight-content">

        {/* HERO */}
        <section className="hero">

          <div className="hero-copy">

            <div className="overline">
              <span />
              SYSTEM OVERVIEW / DEC 2026
            </div>

            <h1>
              Orchestrate<br />
              without <em>limits.</em>
            </h1>

            <p>
              Your workloads. Your resources. Your rules.
              A unified control surface for isolated Linux environments.
            </p>

            <button
              className="launch-button"
              onClick={() => setShowModal(true)}
            >
              <Plus size={18} />
              Launch workload
            </button>

          </div>

          <div className="hero-visual">
            <div className="orbit orbit-one" />
            <div className="orbit orbit-two" />
            <div className="orbit orbit-three" />

            <div className="core">
              <Command size={38} />
              <span>KESTREL</span>
            </div>

            <div className="orbit-label label-one">
              ISOLATION ACTIVE
            </div>

            <div className="orbit-label label-two">
              LINUX KERNEL
            </div>

            <div className="orbit-label label-three">
              RESOURCE CONTROL
            </div>
          </div>

        </section>
        <section>
                    <Monitor />
        </section>

        {/* SYSTEM STRIP */}
        <section className="system-strip">

          <div className="system-title">
            <span className="live-dot" />
            SYSTEM STATUS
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
              <span>ACTIVE WORKLOADS</span>
              <Box size={18} />
            </div>

            <div className="metric-number">
              {String(running).padStart(2, "0")}
              <small> / {containers.length}</small>
            </div>

            <div className="metric-foot">
              <span className="live-dot" />
              Instances currently running
            </div>

          </div>

          <div className="metric-card">

            <div className="metric-heading">
              <span>CPU ALLOCATION</span>
              <Cpu size={18} />
            </div>

            <div className="metric-number">
              —
              <small>%</small>
            </div>

            <div className="metric-bar">
              <i style={{ width: "0%" }} />
            </div>

            <div className="metric-foot">
              Telemetry integration pending
            </div>

          </div>

          <div className="metric-card">

            <div className="metric-heading">
              <span>MEMORY CONSUMPTION</span>
              <MemoryStick size={18} />
            </div>

            <div className="metric-number">
              —
              <small> MB</small>
            </div>

            <div className="metric-bar purple-bar">
              <i style={{ width: "0%" }} />
            </div>

            <div className="metric-foot">
              cgroup memory statistics pending
            </div>

          </div>

          <div className="metric-card">

            <div className="metric-heading">
              <span>NETWORK THROUGHPUT</span>
              <Network size={18} />
            </div>

            <div className="metric-number">
              —
              <small> MB/s</small>
            </div>

            <div className="network-wave">
              〰〰〰〰〰〰〰
            </div>

            <div className="metric-foot">
              Network telemetry pending
            </div>

          </div>

        </section>

        {/* WORKLOADS */}
        <section className="workload-section">

          <div className="section-top">

            <div>
              <div className="overline">
                YOUR ENVIRONMENTS
              </div>

              <h2>
                Workload registry<span>.</span>
              </h2>

              <p>
                Individual application environments managed by KESTREL.
              </p>
            </div>

            <div className="registry-actions">

              <div className="registry-search">
                <Search size={16} />

                <input
                  placeholder="Find workload..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>

              <button
                className="add-button"
                onClick={() => setShowModal(true)}
              >
                <Plus size={17} />
              </button>

            </div>

          </div>

          <div className="workload-grid">

            {visible.length === 0 ? (

              <div className="empty-state">
                <Box size={30} />
                <h3>No workloads found</h3>
                <p>
                  Launch a workload to see it appear here.
                </p>
              </div>

            ) : (

              visible.map((c) => (

                <article
                  className={`workload-card ${c.color}`}
                  key={c.id}
                >

                  <div className="card-top">

                    <div className="workload-symbol">
                      <Box size={22} />
                    </div>

                    <button className="more-button">
                      <MoreHorizontal size={19} />
                    </button>

                  </div>

                  <div className="workload-status">

                    <span
                      className={`status-indicator ${
                        c.status === "running" ? "is-running" : ""
                      }`}
                    />

                    {c.status.toUpperCase()}

                    <span className="workload-id">
                      {c.id}
                    </span>

                  </div>

                  <h3>{c.name}</h3>

                  <p className="image-name">
                    {c.image}
                  </p>

                  <div className="card-divider" />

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

                  <div className="workload-actions">

                    {/* Open application in browser */}
                    {c.status === "running" && c.url && (
                      <a
                        className="workload-control"
                        href={c.url}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <ArrowUpRight size={15} />
                        Open application
                      </a>
                    )}

                    {/* Stop or relaunch workload */}
                    <button
                      className="workload-control"
                      onClick={() => toggle(c.id)}
                    >
                      {c.status === "running" ? (
                        <>
                          <Square size={14} />
                          Stop workload
                        </>
                      ) : (
                        <>
                          <Play size={14} />
                          Relaunch workload
                        </>
                      )}

                      <ArrowUpRight size={15} />
                    </button>

                  </div>

                </article>

              ))

            )}

          </div>

        </section>

        {/* LOWER AREA */}
        <section className="lower-grid">

          <div className="isolation-panel">

            <div className="overline">
              KERNEL CAPABILITIES
            </div>

            <h2>Isolation, by design.</h2>

            <p>
              KESTREL uses native Linux primitives to create
              controlled execution environments.
            </p>

            <div className="capability-list">

              <div>
                <Layers size={17} />
                <span>Namespaces</span>
                <strong>ACTIVE</strong>
              </div>

              <div>
                <Gauge size={17} />
                <span>cgroups v2</span>
                <strong>ACTIVE</strong>
              </div>

              <div>
                <Network size={17} />
                <span>Network isolation</span>
                <strong>PLANNED</strong>
              </div>

            </div>

          </div>

          <div className="activity-panel">

            <div className="activity-heading">

              <div>
                <div className="overline">
                  RUNTIME EVENTS
                </div>

                <h2>Activity stream</h2>
              </div>

              <Activity size={19} />

            </div>

            <div className="event">
              <span className="event-icon">
                <CircleCheck size={16} />
              </span>

              <div>
                <strong>Runtime initialized</strong>
                <small>KESTREL engine ready</small>
              </div>

              <time>INFO</time>
            </div>

            <div className="event">
              <span className="event-icon">
                <Radio size={16} />
              </span>

              <div>
                <strong>Namespace support</strong>
                <small>Linux process isolation</small>
              </div>

              <time>INFO</time>
            </div>

            <div className="event">
              <span className="event-icon">
                <Zap size={16} />
              </span>

              <div>
                <strong>Resource controllers</strong>
                <small>Memory · CPU · PIDs</small>
              </div>

              <time>INFO</time>
            </div>

          </div>

        </section>

        {/* FOOTER */}
        <footer className="flight-footer">
          <span>
            KESTREL / ENGINEERING THE ISOLATION LAYER
          </span>

          <span>
            BUILT WITH C & LINUX KERNEL PRIMITIVES
          </span>
        </footer>

      </main>

      {/* CREATE WORKLOAD MODAL */}
      {showModal && (

        <div
          className="modal-overlay"
          onClick={() => setShowModal(false)}
        >

          <div
            className="create-modal"
            onClick={(e) => e.stopPropagation()}
          >

            <div className="modal-top">

              <div>
                <div className="overline">
                  NEW ENVIRONMENT
                </div>

                <h2>
                  Launch workload<span>.</span>
                </h2>

                <p>
                  Configure a new KESTREL workload.
                </p>
              </div>

              <button
                className="close-button"
                onClick={() => setShowModal(false)}
              >
                <X />
              </button>

            </div>

            <form onSubmit={create}>

              <label>
                WORKLOAD NAME

                <input
                  name="name"
                  required
                  placeholder="e.g. image-processor"
                  value={form.name}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      name: e.target.value
                    })
                  }
                />
              </label>

              <label>
                APPLICATION

                <select
                  value={form.profile}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      profile: e.target.value
                    })
                  }
                >
                  <option value="web-server">
                    BusyBox Web Server
                  </option>

                  <option value="demo-worker">
                    Demo Worker
                  </option>

                  <option value="light-worker">
                    Light Worker
                  </option>
                </select>
              </label>

              <div className="overline form-overline">
                RESOURCE PROFILE
              </div>

              <div className="form-fields">

                <label>
                  MEMORY
                  <input value="128 MB" readOnly />
                </label>

                <label>
                  CPU
                  <input value="50%" readOnly />
                </label>

                <label>
                  MAX PIDS
                  <input value="32" readOnly />
                </label>

              </div>

              <p className="demo-warning">
                Experimental runtime · Uses the predefined
                demo-worker profile.
              </p>

              <div className="modal-actions">

                <button
                  type="button"
                  className="cancel-button"
                  onClick={() => setShowModal(false)}
                >
                  Cancel
                </button>

                <button
                  className="launch-button"
                  disabled={creating}
                >
                  <Plus size={17} />
                  {creating ? "Launching..." : "Create instance"}
                </button>

              </div>

            </form>

          </div>

        </div>

      )}

    </div>
  );
}

export default App;