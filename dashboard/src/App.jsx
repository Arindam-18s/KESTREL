import { useState } from "react";
import {
  Activity, Box, Cpu, HardDrive, Network, Plus,
  Search, Settings, Terminal, LayoutDashboard,
  Play, Square, MoreHorizontal, MemoryStick,
  Server, Zap, ChevronDown, X, Container,
  CircleCheck, Clock, ArrowUpRight, Command
} from "lucide-react";

const initialContainers = [
  {
    id: "kst-001",
    name: "frontend-app",
    image: "nginx:alpine",
    status: "Running",
    cpu: "12.4%",
    memory: "84 MB",
    memoryLimit: "256 MB",
    network: "1.2 MB/s",
    color: "#60a5fa"
  },
  {
    id: "kst-002",
    name: "api-server",
    image: "node:22-alpine",
    status: "Running",
    cpu: "24.8%",
    memory: "142 MB",
    memoryLimit: "512 MB",
    network: "2.8 MB/s",
    color: "#a78bfa"
  },
  {
    id: "kst-003",
    name: "worker-service",
    image: "busybox:latest",
    status: "Stopped",
    cpu: "0%",
    memory: "0 MB",
    memoryLimit: "128 MB",
    network: "0 MB/s",
    color: "#fbbf24"
  }
];

const navigation = [
  { label: "Overview", icon: LayoutDashboard },
  { label: "Containers", icon: Box },
  { label: "Images", icon: HardDrive },
  { label: "Networking", icon: Network }
];

function StatCard({ title, value, subtitle, icon: Icon, color, percentage }) {
  return (
    <div className="stat-card">
      <div className="stat-top">
        <span>{title}</span>
        <div className="stat-icon" style={{ color }}>
          <Icon size={19} />
        </div>
      </div>

      <div className="stat-value">{value}</div>
      <div className="stat-subtitle">{subtitle}</div>

      {percentage !== undefined && (
        <div className="progress-track">
          <div
            className="progress-fill"
            style={{ width: `${percentage}%`, background: color }}
          />
        </div>
      )}
    </div>
  );
}

function App() {
  const [containers, setContainers] = useState(initialContainers);
  const [activePage, setActivePage] = useState("Overview");
  const [showModal, setShowModal] = useState(false);
  const [search, setSearch] = useState("");
  const [form, setForm] = useState({
    name: "",
    image: "busybox:latest",
    memory: "128",
    cpu: "50",
    pids: "32"
  });

  const running = containers.filter(c => c.status === "Running").length;

  const filteredContainers = containers.filter(c =>
    c.name.toLowerCase().includes(search.toLowerCase()) ||
    c.image.toLowerCase().includes(search.toLowerCase())
  );

  function toggleContainer(id) {
    setContainers(previous =>
      previous.map(container =>
        container.id === id
          ? {
              ...container,
              status: container.status === "Running" ? "Stopped" : "Running"
            }
          : container
      )
    );
  }

  function createContainer(e) {
    e.preventDefault();

    const newContainer = {
      id: `kst-${String(Date.now()).slice(-5)}`,
      name: form.name,
      image: form.image,
      status: "Running",
      cpu: "0%",
      memory: "0 MB",
      memoryLimit: `${form.memory} MB`,
      network: "0 MB/s",
      color: "#34d399",
      config: { ...form }
    };

    setContainers(previous => [newContainer, ...previous]);
    setShowModal(false);
    setForm({
      name: "",
      image: "busybox:latest",
      memory: "128",
      cpu: "50",
      pids: "32"
    });
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-logo">
            <Command size={23} />
          </div>
          <div>
            <h2>KESTREL</h2>
            <span>CONTAINER ENGINE</span>
          </div>
        </div>

        <div className="workspace">
          <div className="workspace-icon"><Server size={17} /></div>
          <div>
            <strong>Local Machine</strong>
            <span>Linux · WSL2</span>
          </div>
          <ChevronDown size={15} />
        </div>

        <div className="nav-section">
          <span className="nav-heading">WORKSPACE</span>

          {navigation.map(item => (
            <button
              key={item.label}
              className={`nav-item ${activePage === item.label ? "active" : ""}`}
              onClick={() => setActivePage(item.label)}
            >
              <item.icon size={18} />
              {item.label}
              {item.label === "Containers" && (
                <span className="nav-count">{containers.length}</span>
              )}
            </button>
          ))}
        </div>

        <div className="nav-section">
          <span className="nav-heading">SYSTEM</span>
          <button className="nav-item" onClick={() => setActivePage("Settings")}>
            <Settings size={18} /> Settings
          </button>
          <button className="nav-item" onClick={() => setActivePage("Terminal")}>
            <Terminal size={18} /> Terminal
          </button>
        </div>

        <div className="sidebar-bottom">
          <div className="engine-status">
            <span className="online-dot" />
            <div>
              <strong>Engine Online</strong>
              <span>KESTREL Runtime</span>
            </div>
          </div>
          <div className="version">KESTREL v0.1.0 · DEVELOPMENT</div>
        </div>
      </aside>

      <main className="main-content">
        <header className="topbar">
          <div className="breadcrumb">
            <span>Workspace</span>
            <span className="slash">/</span>
            <strong>{activePage}</strong>
          </div>

          <div className="top-actions">
            <div className="system-indicator">
              <span className="online-dot" />
              Runtime connected (demo)
            </div>
            <button className="icon-button"><Activity size={18} /></button>
            <div className="avatar">K</div>
          </div>
        </header>

        <section className="page-content">
          <div className="page-heading">
            <div>
              <div className="eyebrow">KESTREL CONTROL CENTER</div>
              <h1>{activePage === "Overview" ? "Overview" : activePage}</h1>
              <p>Monitor and manage your isolated application environments.</p>
            </div>

            <button className="primary-button" onClick={() => setShowModal(true)}>
              <Plus size={18} /> Create Container
            </button>
          </div>

          <div className="stats-grid">
            <StatCard
              title="Running Containers"
              value={`${running}`}
              subtitle={`${containers.length} total containers`}
              icon={Container}
              color="#60a5fa"
            />
            <StatCard
              title="CPU Utilization"
              value="37.2%"
              subtitle="Across running containers"
              icon={Cpu}
              color="#a78bfa"
              percentage={37.2}
            />
            <StatCard
              title="Memory Usage"
              value="226 MB"
              subtitle="768 MB configured capacity"
              icon={MemoryStick}
              color="#34d399"
              percentage={29.4}
            />
            <StatCard
              title="Network Traffic"
              value="4.0 MB/s"
              subtitle="Combined container traffic"
              icon={Network}
              color="#fbbf24"
            />
          </div>

          <div className="section-heading">
            <div>
              <h2>Container Instances</h2>
              <p>Manage your running and stopped containers.</p>
            </div>
            <button className="secondary-button" onClick={() => setActivePage("Containers")}>
              View all <ArrowUpRight size={15} />
            </button>
          </div>

          <div className="container-panel">
            <div className="table-toolbar">
              <div className="table-tabs">
                <button className="selected-tab">All containers <span>{containers.length}</span></button>
                <button>Running <span>{running}</span></button>
              </div>

              <div className="search-box">
                <Search size={16} />
                <input
                  placeholder="Search containers..."
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                />
              </div>
            </div>

            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>CONTAINER</th>
                    <th>STATUS</th>
                    <th>CPU</th>
                    <th>MEMORY</th>
                    <th>NETWORK</th>
                    <th>ACTIONS</th>
                  </tr>
                </thead>

                <tbody>
                  {filteredContainers.map(container => (
                    <tr key={container.id}>
                      <td>
                        <div className="container-name">
                          <div className="container-icon" style={{ color: container.color }}>
                            <Box size={19} />
                          </div>
                          <div>
                            <strong>{container.name}</strong>
                            <span>{container.image} · {container.id}</span>
                          </div>
                        </div>
                      </td>

                      <td>
                        <span className={`status ${container.status.toLowerCase()}`}>
                          <span className="status-dot" />
                          {container.status}
                        </span>
                      </td>

                      <td className="metric">{container.cpu}</td>
                      <td>
                        <div className="memory-cell">
                          <strong>{container.memory}</strong>
                          <span>of {container.memoryLimit}</span>
                        </div>
                      </td>
                      <td className="metric">{container.network}</td>
                      <td>
                        <div className="row-actions">
                          <button
                            className="action-button"
                            title={container.status === "Running" ? "Stop" : "Start"}
                            onClick={() => toggleContainer(container.id)}
                          >
                            {container.status === "Running"
                              ? <Square size={15} />
                              : <Play size={15} />}
                          </button>
                          <button className="action-button"><MoreHorizontal size={17} /></button>
                        </div>
                      </td>
                    </tr>
                  ))}

                  {filteredContainers.length === 0 && (
                    <tr>
                      <td colSpan="6" className="empty-state">
                        No matching containers found.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="table-footer">
              Showing {filteredContainers.length} of {containers.length} containers
              <span><CircleCheck size={14} /> All systems operational</span>
            </div>
          </div>

          <div className="bottom-grid">
            <div className="info-card">
              <div className="info-card-heading">
                <div>
                  <h3><Zap size={17} /> Resource Isolation</h3>
                  <p>Linux cgroups v2 resource controller</p>
                </div>
                <span className="feature-badge">ACTIVE</span>
              </div>
              <div className="feature-list">
                <div><CircleCheck size={15} /> Memory limits <span>Enabled</span></div>
                <div><CircleCheck size={15} /> CPU quotas <span>Enabled</span></div>
                <div><CircleCheck size={15} /> PID restrictions <span>Enabled</span></div>
              </div>
            </div>

            <div className="info-card">
              <div className="info-card-heading">
                <div>
                  <h3><Network size={17} /> Network Isolation</h3>
                  <p>Linux network namespaces</p>
                </div>
                <span className="feature-badge">ACTIVE</span>
              </div>
              <div className="network-summary">
                <div>
                  <span>Namespace isolation</span>
                  <strong>Enabled</strong>
                </div>
                <div>
                  <span>Virtual interfaces</span>
                  <strong>In development</strong>
                </div>
              </div>
            </div>
          </div>

          <footer className="footer">
            <span>KESTREL CONTAINER ENGINE</span>
            <span>Built with C · Linux Namespaces · cgroups v2</span>
          </footer>
        </section>
      </main>

      {showModal && (
        <div className="modal-backdrop" onClick={() => setShowModal(false)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <div className="modal-heading">
              <div>
                <div className="eyebrow">NEW INSTANCE</div>
                <h2>Create Container</h2>
                <p>Configure your isolated application environment.</p>
              </div>
              <button className="icon-button" onClick={() => setShowModal(false)}>
                <X size={19} />
              </button>
            </div>

            <form onSubmit={createContainer}>
              <label>
                Container name
                <input
                  required
                  placeholder="e.g. my-application"
                  value={form.name}
                  onChange={e => setForm({ ...form, name: e.target.value })}
                />
              </label>

              <label>
                Application image / command
                <select
                  value={form.image}
                  onChange={e => setForm({ ...form, image: e.target.value })}
                >
                  <option value="busybox:latest">BusyBox · Lightweight shell</option>
                  <option value="nginx:alpine">Nginx · Web server (planned)</option>
                  <option value="node:22-alpine">Node.js · Application (planned)</option>
                </select>
              </label>

              <div className="form-section-title">RESOURCE CONFIGURATION</div>

              <div className="form-grid">
                <label>
                  Memory (MB)
                  <input
                    type="number"
                    min="16"
                    required
                    value={form.memory}
                    onChange={e => setForm({ ...form, memory: e.target.value })}
                  />
                </label>

                <label>
                  CPU (%)
                  <input
                    type="number"
                    min="1"
                    max="100"
                    required
                    value={form.cpu}
                    onChange={e => setForm({ ...form, cpu: e.target.value })}
                  />
                </label>

                <label>
                  Maximum PIDs
                  <input
                    type="number"
                    min="1"
                    required
                    value={form.pids}
                    onChange={e => setForm({ ...form, pids: e.target.value })}
                  />
                </label>
              </div>

              <div className="modal-actions">
                <button type="button" className="secondary-button" onClick={() => setShowModal(false)}>
                  Cancel
                </button>
                <button type="submit" className="primary-button">
                  <Plus size={17} /> Create instance
                </button>
              </div>
              <p className="demo-notice">
                Demo mode: this form creates a local dashboard entry, not a real container.
              </p>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;