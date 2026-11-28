import { useCallback, useEffect, useRef, useState } from "react";
import { Channel } from "@tauri-apps/api/core";
import { Plus, SquareTerminal, Terminal as TerminalIcon, Trash, X } from "lucide-react";
import clsx from "clsx";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import {
  terminalClose,
  terminalOpen as openTerminalSession,
  terminalResize,
  terminalWrite,
  toIpcError,
  type IpcError,
  type TerminalEvent,
} from "../../lib/ipc";
import { useApp } from "../../state/app";
import { Spinner } from "../ui/Feedback";

interface Session {
  key: string;
  sessionId: string | null;
  profileId: string | null;
  title: string;
  status: "opening" | "open" | "exited" | "error";
  exitCode?: number | null;
  error?: IpcError;
}

function encodeBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    const slice = bytes.subarray(index, index + chunk);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function decodeBase64(data: string): string {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new TextDecoder().decode(bytes);
}

export function TerminalDrawer() {
  const {
    terminalOpen,
    setTerminalOpen,
    terminalHeight,
    setTerminalHeight,
    terminalRequest,
    profiles,
  } = useApp();

  const [sessions, setSessions] = useState<Session[]>([]);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const sessionsRef = useRef<Session[]>([]);
  const writers = useRef(new Map<string, (data: string) => void>());
  const pending = useRef(new Map<string, string>());
  const sessionCounter = useRef(1);
  const handledRequest = useRef(0);

  useEffect(() => {
    sessionsRef.current = sessions;
  }, [sessions]);

  const commitSessions = useCallback((next: Session[]) => {
    sessionsRef.current = next;
    setSessions(next);
  }, []);

  const patchSession = useCallback(
    (key: string, patch: Partial<Session>) => {
      commitSessions(
        sessionsRef.current.map((session) =>
          session.key === key ? { ...session, ...patch } : session,
        ),
      );
    },
    [commitSessions],
  );

  const pushData = useCallback((key: string, text: string) => {
    const writer = writers.current.get(key);
    if (writer) {
      writer(text);
    } else {
      pending.current.set(key, (pending.current.get(key) ?? "") + text);
    }
  }, []);

  const openSession = useCallback(
    async (profileId: string | null) => {
      const key = `term_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const profile = profileId ? profiles.find((item) => item.id === profileId) : null;
      const title = profile
        ? `${profile.name}`
        : `Shell ${sessionCounter.current++}`;
      const session: Session = {
        key,
        sessionId: null,
        profileId,
        title,
        status: "opening",
      };
      commitSessions([...sessionsRef.current, session]);
      setActiveKey(key);

      let assignedId: string | null = null;
      const channel = new Channel<TerminalEvent>((event) => {
        if (event.type === "data") {
          pushData(key, decodeBase64(event.data));
        } else if (event.type === "exit") {
          patchSession(key, { status: "exited", exitCode: event.code });
        }
      });

      try {
        const result = await openTerminalSession(
          {
            cwd: null,
            cols: 80,
            rows: 24,
            profileId,
          },
          channel,
        );
        assignedId = result.sessionId;
        if (!sessionsRef.current.some((item) => item.key === key)) {
          void terminalClose(result.sessionId).catch(() => {
            // The user closed the tab while the shell was opening.
          });
          return;
        }
        const exited = sessionsRef.current.find((item) => item.key === key)?.status === "exited";
        patchSession(key, {
          sessionId: result.sessionId,
          ...(exited ? {} : { status: "open" as const }),
        });
        const queued = pending.current.get(key);
        if (queued) {
          pending.current.delete(key);
          writers.current.get(key)?.(queued);
        }
      } catch (error) {
        patchSession(key, {
          status: "error",
          error: toIpcError(error),
          sessionId: assignedId,
        });
      }
    },
    [commitSessions, patchSession, profiles, pushData],
  );

  const closeSession = useCallback(
    async (key: string) => {
      const session = sessionsRef.current.find((item) => item.key === key);
      if (session?.sessionId) {
        try {
          await terminalClose(session.sessionId);
        } catch {
          // The PTY may already be gone; removing the tab is still correct.
        }
      }
      writers.current.delete(key);
      pending.current.delete(key);
      const next = sessionsRef.current.filter((item) => item.key !== key);
      commitSessions(next);
      setActiveKey((active) => {
        if (active !== key) return active;
        return next[next.length - 1]?.key ?? null;
      });
    },
    [commitSessions],
  );

  useEffect(() => {
    if (!terminalRequest || terminalRequest.nonce === handledRequest.current) return;
    handledRequest.current = terminalRequest.nonce;
    void openSession(terminalRequest.profileId);
  }, [openSession, terminalRequest]);

  const killSession = async (key: string) => {
    const session = sessionsRef.current.find((item) => item.key === key);
    if (!session?.sessionId || session.status !== "open") return;
    try {
      await terminalClose(session.sessionId);
      patchSession(key, { status: "exited", exitCode: null });
    } catch (error) {
      patchSession(key, { status: "error", error: toIpcError(error) });
    }
  };

  const dragRef = useRef<{ startY: number; startHeight: number } | null>(null);
  const startResize = (event: React.PointerEvent) => {
    event.preventDefault();
    dragRef.current = { startY: event.clientY, startHeight: terminalHeight };
    const move = (moveEvent: PointerEvent) => {
      if (!dragRef.current) return;
      const delta = dragRef.current.startY - moveEvent.clientY;
      setTerminalHeight(dragRef.current.startHeight + delta);
      window.dispatchEvent(new Event("resize"));
    };
    const up = () => {
      dragRef.current = null;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const registerWriter = useCallback((key: string, writer: (data: string) => void) => {
    writers.current.set(key, writer);
    const queued = pending.current.get(key);
    if (queued) {
      pending.current.delete(key);
      writer(queued);
    }
    return () => {
      writers.current.delete(key);
    };
  }, []);

  return (
    <section
      className={clsx("terminal-drawer", !terminalOpen && "terminal-drawer-closed")}
      aria-label="Terminal"
      aria-hidden={!terminalOpen}
    >
      <div
        className="terminal-resize"
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize terminal"
        onPointerDown={startResize}
      />
      <div className="terminal-head">
        <span className="terminal-title">
          <SquareTerminal size={13} aria-hidden="true" /> Terminal
        </span>
        <div className="terminal-tabs" role="tablist" aria-label="Terminal sessions">
          {sessions.map((session) => (
            <div
              key={session.key}
              role="tab"
              aria-selected={activeKey === session.key}
              tabIndex={0}
              className={clsx("terminal-tab", activeKey === session.key && "terminal-tab-active")}
              onClick={() => setActiveKey(session.key)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  setActiveKey(session.key);
                }
              }}
              onAuxClick={(event) => {
                if (event.button === 1) void closeSession(session.key);
              }}
            >
              <TerminalIcon size={11} aria-hidden="true" />
              <span>{session.title}</span>
              {session.status === "opening" ? <Spinner size={10} /> : null}
              {session.status === "exited" ? <span className="mini-badge">exited</span> : null}
              {session.status === "error" ? <span className="mini-badge mini-badge-danger">error</span> : null}
              <button
                type="button"
                className="terminal-tab-close"
                aria-label={`Close ${session.title}`}
                onClick={(event) => {
                  event.stopPropagation();
                  void closeSession(session.key);
                }}
              >
                <X size={10} />
              </button>
            </div>
          ))}
        </div>
        <span className="spacer" />
        {activeKey ? (
          <button
            type="button"
            className="icon-button icon-button-xs"
            aria-label="Kill terminal process"
            title="Kill process"
            onClick={() => void killSession(activeKey)}
            disabled={
              sessions.find((session) => session.key === activeKey)?.status !== "open"
            }
          >
            <Trash size={12} />
          </button>
        ) : null}
        <button
          type="button"
          className="icon-button icon-button-xs"
          aria-label="New terminal"
          title="New terminal"
          onClick={() => void openSession(null)}
        >
          <Plus size={13} />
        </button>
        <button
          type="button"
          className="icon-button icon-button-xs"
          aria-label="Close terminal drawer"
          title="Close drawer"
          onClick={() => setTerminalOpen(false)}
        >
          <X size={13} />
        </button>
      </div>

      <div className="terminal-body" style={{ height: terminalOpen ? terminalHeight : 0 }}>
        {sessions.length === 0 ? (
          <div className="terminal-empty">
            <SquareTerminal size={24} aria-hidden="true" />
            <span>No terminal sessions.</span>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => void openSession(null)}
            >
              New terminal
            </button>
            <p>
              “Terminal for this connection” in the sidebar injects MYSQL_PWD / PG* / MONGODB_URI
              so the client works without retyping a password.
            </p>
          </div>
        ) : (
          sessions.map((session) => (
            <div
              key={session.key}
              className="terminal-pane"
              role="tabpanel"
              hidden={activeKey !== session.key}
            >
              {session.sessionId ? (
                <TerminalPane
                  sessionKey={session.key}
                  sessionId={session.sessionId}
                  active={activeKey === session.key && terminalOpen}
                  registerWriter={registerWriter}
                />
              ) : session.status === "error" ? null : (
                <div className="terminal-opening">
                  <Spinner size={14} /> Opening shell…
                </div>
              )}
              {session.status === "error" && session.error ? (
                <div className="terminal-notice terminal-notice-error" role="alert">
                  <strong>{session.error.code}</strong>
                  <span>{session.error.message}</span>
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => {
                      void closeSession(session.key);
                      void openSession(session.profileId);
                    }}
                  >
                    Retry
                  </button>
                </div>
              ) : null}
              {session.status === "exited" ? (
                <div className="terminal-notice" role="status">
                  <span>
                    Process exited
                    {session.exitCode !== null && session.exitCode !== undefined
                      ? ` with code ${session.exitCode}`
                      : ""}
                    .
                  </span>
                  <button type="button" className="link-button" onClick={() => void closeSession(session.key)}>
                    Close tab
                  </button>
                </div>
              ) : null}
            </div>
          ))
        )}
      </div>
    </section>
  );
}

function TerminalPane({
  sessionKey,
  sessionId,
  active,
  registerWriter,
}: {
  sessionKey: string;
  sessionId: string;
  active: boolean;
  registerWriter: (key: string, writer: (data: string) => void) => () => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const term = new Terminal({
      fontFamily:
        'ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace',
      fontSize: 12,
      lineHeight: 1.35,
      cursorBlink: true,
      scrollback: 5000,
      theme: {
        background: "#111419",
        foreground: "#d7dce3",
        cursor: "#e8a33d",
        selectionBackground: "#e8a33d33",
        black: "#111419",
        red: "#e07a6a",
        green: "#a9c98d",
        yellow: "#d5c08a",
        blue: "#8fb3d9",
        magenta: "#c9a0d8",
        cyan: "#7fc4c9",
        white: "#d7dce3",
        brightBlack: "#6f7785",
        brightWhite: "#f2f4f7",
      },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    term.textarea?.setAttribute("aria-label", "Terminal input");
    termRef.current = term;
    fitRef.current = fit;
    try {
      fit.fit();
    } catch {
      // The pane can be hidden during the first layout pass.
    }

    const unregister = registerWriter(sessionKey, (data) => term.write(data));

    const dataDisposable = term.onData((data) => {
      void terminalWrite(sessionId, encodeBase64(data)).catch(() => {
        // The session can disappear while a keystroke is in flight.
      });
    });
    const resizeDisposable = term.onResize(({ cols, rows }) => {
      void terminalResize(sessionId, cols, rows).catch(() => {
        // exit races are expected
      });
    });

    const observer = new ResizeObserver(() => {
      try {
        fit.fit();
      } catch {
        // hidden panes have no measurable size
      }
    });
    observer.observe(host);

    return () => {
      unregister();
      observer.disconnect();
      dataDisposable.dispose();
      resizeDisposable.dispose();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [registerWriter, sessionId, sessionKey]);

  useEffect(() => {
    if (!active) return;
    const timer = window.setTimeout(() => {
      try {
        fitRef.current?.fit();
        termRef.current?.focus();
      } catch {
        // not visible yet
      }
    }, 50);
    return () => window.clearTimeout(timer);
  }, [active]);

  return <div className="xterm-host" ref={hostRef} />;
}
