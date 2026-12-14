import { CircleDot, Command, SquareTerminal } from "lucide-react";
import clsx from "clsx";
import { useApp } from "../../state/app";
import { isMac } from "../../lib/keyboard";
import { DIALECTS } from "../../lib/dialect";

export function StatusBar() {
  const {
    profiles,
    runtimes,
    activeTab,
    terminalOpen,
    setTerminalOpen,
    setPaletteOpen,
    appInfo,
  } = useApp();

  const connectionId = activeTab?.connectionId ?? null;
  const profile = profiles.find((item) => item.id === connectionId);
  const runtime = connectionId ? runtimes[connectionId] : null;
  const connected = runtime?.status === "connected";

  return (
    <footer className="statusbar">
      <div className="status-left">
        {profile ? (
          <>
            <span
              className={clsx("status-dot", connected ? "status-dot-ok" : "status-dot-idle")}
              aria-hidden="true"
            />
            <span className="status-conn">{profile.name}</span>
            <span className="status-sep">·</span>
            <span className="mono status-db">
              {DIALECTS[profile.dialect].label}
              {runtime?.info ? ` ${runtime.info.serverVersion}` : ""}
            </span>
            {profile.readOnly ? <span className="mini-badge">RO</span> : null}
            {connected && runtime?.info ? (
              <>
                <span className="status-sep">·</span>
                <span className="status-muted">{Math.round(runtime.info.latencyMs)} ms</span>
              </>
            ) : null}
          </>
        ) : (
          <span className="status-muted">No active document</span>
        )}
        {activeTab ? (
          <>
            <span className="status-sep">·</span>
            <span className="status-muted">
              {activeTab.kind === "query"
                ? `query · ${activeTab.schema === activeTab.database ? activeTab.database : `${activeTab.database}.${activeTab.schema}`}`
                : activeTab.kind === "table-data"
                  ? `data · ${activeTab.schema === activeTab.database ? activeTab.database : `${activeTab.database}.${activeTab.schema}`}.${activeTab.table}`
                  : activeTab.kind === "designer"
                    ? `designer · ${activeTab.schema === activeTab.database ? activeTab.database : `${activeTab.database}.${activeTab.schema}`}`
                    : activeTab.kind === "er-diagram"
                      ? `relationships · ${activeTab.schema === activeTab.database ? activeTab.database : `${activeTab.database}.${activeTab.schema}`}`
                      : `documents · ${activeTab.database}.${activeTab.collection}`}
            </span>
          </>
        ) : null}
      </div>

      <div className="status-right">
        <button
          type="button"
          className="status-button"
          onClick={() => setPaletteOpen(true)}
          aria-label="Open command palette"
        >
          <Command size={11} aria-hidden="true" />
          <span>{isMac ? "⌘K" : "Ctrl K"}</span>
        </button>
        <button
          type="button"
          className={clsx("status-button", terminalOpen && "status-button-active")}
          onClick={() => setTerminalOpen(!terminalOpen)}
          aria-pressed={terminalOpen}
          aria-label="Toggle terminal drawer"
        >
          <SquareTerminal size={11} aria-hidden="true" />
          <span>Terminal</span>
        </button>
        <span className="status-sep">·</span>
        <span className="status-muted">
          {appInfo ? `v${appInfo.version} · ${appInfo.platform}` : "keizquery"}
        </span>
        <CircleDot size={9} className="status-badge-dot" aria-hidden="true" />
      </div>
    </footer>
  );
}
