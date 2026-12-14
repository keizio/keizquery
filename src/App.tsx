import { useCallback, useEffect, useRef } from "react";
import {
  Command,
  FilePlus,
  Plus,
  RefreshCw,
  SquareTerminal,
  Database,
  CornerDownLeft,
  Search,
  X,
} from "lucide-react";
import clsx from "clsx";
import { useApp } from "./state/app";
import { Sidebar } from "./components/sidebar/Sidebar";
import { TabStrip } from "./components/tabs/TabStrip";
import { QueryTab } from "./components/query/QueryTab";
import { DataTab } from "./components/data/DataTab";
import { DesignerTab } from "./components/designer/DesignerTab";
import { MongoTab } from "./components/mongo/MongoTab";
import { ErTab } from "./components/er/ErTab";
import { TerminalDrawer } from "./components/terminal/TerminalDrawer";
import { StatusBar } from "./components/shell/StatusBar";
import { CommandPalette } from "./components/palette/CommandPalette";
import { useToast } from "./components/ui/Toast";
import { isMac } from "./lib/keyboard";
import { ErrorBoundary } from "./components/ui/ErrorBoundary";
import { BrandMark } from "./components/brand/BrandMark";

function App() {
  const {
    profiles,
    runtimes,
    tabs,
    activeTab,
    activeTabId,
    openQueryTab,
    sidebarWidth,
    setSidebarWidth,
    terminalOpen,
    setTerminalOpen,
    setPaletteOpen,
    refreshProfiles,
  } = useApp();
  const { notify } = useToast();
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);

  const newQuery = useCallback(() => {
    const activeConnection =
      activeTab?.connectionId &&
      profiles.find((profile) => profile.id === activeTab.connectionId)?.dialect !== "mongodb"
        ? activeTab.connectionId
        : null;
    const connectedSql = profiles.find(
      (profile) =>
        profile.dialect !== "mongodb" && runtimes[profile.id]?.status === "connected",
    );
    const anySql = profiles.find((profile) => profile.dialect !== "mongodb");
    const connectionId = activeConnection ?? connectedSql?.id ?? anySql?.id ?? null;
    if (!connectionId) {
      notify("Add a SQL connection first; MongoDB uses collection tabs.", "info");
      return;
    }
    const database =
      activeTab?.connectionId === connectionId &&
      activeTab.kind !== "mongo-collection"
        ? activeTab.database
        : null;
    const schema =
      activeTab?.connectionId === connectionId &&
      activeTab.kind !== "mongo-collection"
        ? activeTab.schema
        : null;
    void openQueryTab(connectionId, database, schema, "");
  }, [activeTab, notify, openQueryTab, profiles, runtimes]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey)) return;
      if (document.querySelector(".dialog-backdrop, .palette-backdrop, .context-menu")) return;
      const key = event.key.toLowerCase();
      if (key === "k") {
        event.preventDefault();
        setPaletteOpen(true);
      } else if (key === "t") {
        event.preventDefault();
        newQuery();
      } else if (key === "j") {
        event.preventDefault();
        setTerminalOpen((current) => !current);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [newQuery, setPaletteOpen, setTerminalOpen]);

  const startSidebarResize = (event: React.PointerEvent) => {
    event.preventDefault();
    dragRef.current = { startX: event.clientX, startWidth: sidebarWidth };
    document.body.classList.add("resizing");
    const move = (moveEvent: PointerEvent) => {
      if (!dragRef.current) return;
      setSidebarWidth(dragRef.current.startWidth + (moveEvent.clientX - dragRef.current.startX));
    };
    const up = () => {
      dragRef.current = null;
      document.body.classList.remove("resizing");
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const connectedCount = profiles.filter(
    (profile) => runtimes[profile.id]?.status === "connected",
  ).length;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            <BrandMark size={30} />
          </span>
          <span className="brand-name">keizquery</span>
          <span className="brand-sub">database client</span>
        </div>
        <div className="topbar-actions">
          <button
            type="button"
            className="icon-button"
            aria-label="Refresh connections"
            title="Refresh connections"
            onClick={() => void refreshProfiles()}
          >
            <RefreshCw size={14} />
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={newQuery}
            title={isMac ? "New query (⌘T)" : "New query (Ctrl T)"}
          >
            <FilePlus size={13} /> New query
          </button>
          <button
            type="button"
            className={clsx("icon-button", terminalOpen && "icon-button-active")}
            aria-label="Toggle terminal"
            aria-pressed={terminalOpen}
            title={isMac ? "Terminal (⌘J)" : "Terminal (Ctrl J)"}
            onClick={() => setTerminalOpen((current) => !current)}
          >
            <SquareTerminal size={15} />
          </button>
          <button
            type="button"
            className="palette-trigger"
            onClick={() => setPaletteOpen(true)}
            aria-label="Open command palette"
          >
            <Search size={12} aria-hidden="true" />
            <span>Commands</span>
            <kbd className="kbd">{isMac ? "⌘K" : "Ctrl K"}</kbd>
          </button>
        </div>
        <div className="topbar-meta" aria-label="Connection summary">
          <span className={clsx("status-dot", connectedCount > 0 && "status-dot-ok")} />
          <span>
            {connectedCount} of {profiles.length} connected
          </span>
        </div>
      </header>

      <div className="workspace">
        <Sidebar />
        <div
          className="sidebar-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize connection sidebar"
          aria-valuemin={200}
          aria-valuemax={460}
          aria-valuenow={sidebarWidth}
          tabIndex={0}
          onPointerDown={startSidebarResize}
          onKeyDown={(event) => {
            if (event.key === "ArrowLeft") {
              event.preventDefault();
              setSidebarWidth(sidebarWidth - 16);
            } else if (event.key === "ArrowRight") {
              event.preventDefault();
              setSidebarWidth(sidebarWidth + 16);
            }
          }}
        />

        <main className="main-area">
          <TabStrip />
          <div className="doc-area">
            {tabs.length === 0 ? (
              <Welcome onNewQuery={newQuery} />
            ) : (
              tabs.map((tab) => (
                <div
                  key={tab.id}
                  className="doc-slot"
                  hidden={tab.id !== activeTabId}
                  aria-hidden={tab.id !== activeTabId}
                >
                  <ErrorBoundary key={tab.id} label={`Doc “${tab.title}” crashed`}>
                    {tab.kind === "query" ? <QueryTab tab={tab} /> : null}
                    {tab.kind === "table-data" ? <DataTab tab={tab} /> : null}
                    {tab.kind === "designer" ? <DesignerTab tab={tab} /> : null}
                    {tab.kind === "mongo-collection" ? <MongoTab tab={tab} /> : null}
                    {tab.kind === "er-diagram" ? <ErTab tab={tab} /> : null}
                  </ErrorBoundary>
                </div>
              ))
            )}
          </div>
        </main>
      </div>

      <TerminalDrawer />
      <StatusBar />
      <CommandPalette />
    </div>
  );
}

function Welcome({ onNewQuery }: { onNewQuery: () => void }) {
  const { profiles, runtimes, setPaletteOpen } = useApp();
  const connected = profiles.some(
    (profile) => runtimes[profile.id]?.status === "connected",
  );

  return (
    <div className="welcome">
      <div className="welcome-inner">
        <div className="welcome-kicker">No document open</div>
        <h1 className="welcome-title">
          Browse, query and reshape <span className="accent">four engines</span> from one window.
        </h1>
        <p className="welcome-copy">
          Expand a connection in the left tree, then double-click a table, view or collection. Query
          tabs, table data and designers each open as documents and stay alive while you switch.
        </p>

        <div className="welcome-actions">
          <button type="button" className="btn btn-primary" onClick={onNewQuery}>
            <FilePlus size={14} /> New query
          </button>
          <button type="button" className="btn" onClick={() => setPaletteOpen(true)}>
            <Command size={14} /> Command palette
          </button>
          {!connected && profiles.length > 0 ? (
            <span className="welcome-hint">
              <Database size={13} /> Double-click a connection to open a session.
            </span>
          ) : null}
          {profiles.length === 0 ? (
            <span className="welcome-hint">
              <Plus size={13} /> Add your first connection from the sidebar.
            </span>
          ) : null}
        </div>

        <div className="welcome-grid">
          <section className="welcome-card">
            <h2>Keyboard</h2>
            <dl className="shortcut-list">
              <div>
                <dt>
                  <kbd className="kbd">{isMac ? "⌘K" : "Ctrl K"}</kbd>
                </dt>
                <dd>Command palette</dd>
              </div>
              <div>
                <dt>
                  <kbd className="kbd">{isMac ? "⌘T" : "Ctrl T"}</kbd>
                </dt>
                <dd>New query tab</dd>
              </div>
              <div>
                <dt>
                  <kbd className="kbd">{isMac ? "⌘W" : "Ctrl W"}</kbd>
                </dt>
                <dd>Close active tab</dd>
              </div>
              <div>
                <dt>
                  <kbd className="kbd">{isMac ? "⌘↵" : "Ctrl ↵"}</kbd>
                </dt>
                <dd>Run all SQL</dd>
              </div>
              <div>
                <dt>
                  <kbd className="kbd">{isMac ? "⇧⌘↵" : "Shift Ctrl ↵"}</kbd>
                </dt>
                <dd>Run selection</dd>
              </div>
              <div>
                <dt>
                  <kbd className="kbd">{isMac ? "⌘J" : "Ctrl J"}</kbd>
                </dt>
                <dd>Terminal drawer</dd>
              </div>
            </dl>
          </section>

          <section className="welcome-card">
            <h2>What the grid does</h2>
            <ul className="welcome-list">
              <li>
                <CornerDownLeft size={12} aria-hidden="true" />
                Double-click a cell to edit inline; changes stage per row and apply with the primary
                key.
              </li>
              <li>
                <Search size={12} aria-hidden="true" />
                Filter builder, server paging and sortable columns; totals when the server returns
                them.
              </li>
              <li>
                <X size={12} aria-hidden="true" />
                NULL stays distinct from an empty string; long text, JSON and base64 open in a cell
                viewer.
              </li>
              <li>
                <Database size={12} aria-hidden="true" />
                No primary key or a read-only profile means no staged writes, with a banner saying
                why.
              </li>
            </ul>
          </section>
        </div>

        <p className="welcome-foot">
          MySQL · MariaDB · PostgreSQL · MongoDB — one Rust data layer, one window.
        </p>
      </div>
    </div>
  );
}

export default App;
