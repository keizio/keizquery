import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Braces,
  Database,
  FilePlus,
  PencilRuler,
  Plug,
  RefreshCw,
  Search,
  SquareTerminal,
  Table2,
  Terminal,
} from "lucide-react";
import clsx from "clsx";
import { useApp } from "../../state/app";
import { useToast } from "../ui/Toast";
import { DIALECTS } from "../../lib/dialect";

interface Command {
  id: string;
  label: string;
  hint?: string;
  group: string;
  icon: React.ReactNode;
  keywords?: string;
  run: () => void;
}

export function CommandPalette() {
  const {
    paletteOpen,
    setPaletteOpen,
    profiles,
    runtimes,
    tabs,
    activeTab,
    openQueryTab,
    openTableData,
    openDesigner,
    openMongoCollection,
    setActiveTabId,
    connect,
    refreshProfiles,
    requestTerminal,
    terminalOpen,
    setTerminalOpen,
    defaultDatabase,
    defaultSchema,
    appInfo,
  } = useApp();
  const { notify } = useToast();
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!paletteOpen) return;
    setQuery("");
    setIndex(0);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 10);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.clearTimeout(timer);
      document.body.style.overflow = previousOverflow;
    };
  }, [paletteOpen]);

  const activeConnectionId = useMemo(() => {
    if (activeTab) return activeTab.connectionId;
    const connected = profiles.find((profile) => runtimes[profile.id]?.status === "connected");
    return connected?.id ?? profiles[0]?.id ?? null;
  }, [activeTab, profiles, runtimes]);

  const commands = useMemo<Command[]>(() => {
    if (!paletteOpen) return [];
    const list: Command[] = [];
    const activeProfile = profiles.find((profile) => profile.id === activeConnectionId);
    const activeDb = activeConnectionId
      ? defaultDatabase(activeConnectionId) ?? activeProfile?.database ?? null
      : null;
    const queryProfile =
      activeProfile && activeProfile.dialect !== "mongodb"
        ? activeProfile
        : profiles.find(
            (profile) =>
              profile.dialect !== "mongodb" && runtimes[profile.id]?.status === "connected",
          ) ?? profiles.find((profile) => profile.dialect !== "mongodb");
    const queryDb =
      queryProfile && activeTab?.connectionId === queryProfile.id && activeTab.kind !== "mongo-collection"
        ? activeTab.database
        : queryProfile
          ? defaultDatabase(queryProfile.id)
          : null;
    const querySchema =
      queryProfile && queryDb
        ? activeTab?.connectionId === queryProfile.id &&
          activeTab.kind !== "mongo-collection"
          ? activeTab.schema
          : defaultSchema(queryProfile.id, queryDb)
        : null;
    const activeSchema = activeConnectionId && activeDb
      ? defaultSchema(activeConnectionId, activeDb)
      : null;

    list.push({
      id: "new-query",
      label: "New query tab",
      hint: "⌘T",
      group: "Create",
      icon: <FilePlus size={14} />,
      keywords: "sql editor",
      run: () => {
        if (!queryProfile) {
          notify("Add a SQL connection first; MongoDB uses collection tabs.", "info");
          return;
        }
        void openQueryTab(queryProfile.id, queryDb, querySchema, "");
      },
    });
    list.push({
      id: "new-terminal",
      label: "New terminal",
      group: "Terminal",
      icon: <Terminal size={14} />,
      keywords: "shell pty",
      run: () => requestTerminal(null),
    });
    list.push({
      id: "toggle-terminal",
      label: terminalOpen ? "Hide terminal drawer" : "Show terminal drawer",
      group: "Terminal",
      icon: <SquareTerminal size={14} />,
      run: () => setTerminalOpen(!terminalOpen),
    });
    if (activeConnectionId) {
      list.push({
        id: "conn-terminal",
        label: `Terminal for ${activeProfile?.name ?? "active connection"}`,
        group: "Terminal",
        icon: <Plug size={14} />,
        keywords: "mysql psql mongosh env",
        run: () => requestTerminal(activeConnectionId),
      });
    }
    if (activeConnectionId && activeDb && activeProfile?.dialect !== "mongodb") {
      list.push({
        id: "new-table",
        label: "New table designer",
        group: "Create",
        icon: <PencilRuler size={14} />,
        keywords: "create ddl",
        run: () => void openDesigner(activeConnectionId, activeDb, activeSchema ?? activeDb, null),
      });
    }
    list.push({
      id: "refresh-connections",
      label: "Refresh connections",
      group: "Connections",
      icon: <RefreshCw size={14} />,
      run: () => void refreshProfiles(),
    });
    list.push({
      id: "about",
      label: "About keizquery",
      group: "Help",
      icon: <Database size={14} />,
      run: () =>
        notify(
          appInfo
            ? `keizquery ${appInfo.version} · ${appInfo.platform}`
            : "keizquery · version unavailable",
          "info",
        ),
    });

    for (const profile of profiles) {
      const runtime = runtimes[profile.id];
      if (runtime?.status !== "connected") {
        list.push({
          id: `connect-${profile.id}`,
          label: `Connect ${profile.name}`,
          hint: `${DIALECTS[profile.dialect].label} · ${profile.host}:${profile.port}`,
          group: "Connections",
          icon: <Plug size={14} />,
          keywords: "open session",
          run: () => void connect(profile.id),
        });
      }
      if (runtime?.status === "connected") {
        const schemas = runtime.namespaces.flatMap((entry) =>
          entry.children.length > 0
            ? entry.children.map((child) => ({ database: entry.name, schema: child }))
            : [{ database: entry.name, schema: entry }],
        );
        for (const { database: db, schema } of schemas) {
          for (const object of schema.objects) {
            const qualified = schema.name === db ? db : `${db}.${schema.name}`;
            list.push({
              id: `open-${profile.id}-${db}-${schema.name}-${object.kind}-${object.name}`,
              label: `${object.name}`,
              hint: `${profile.name} / ${qualified}`,
              group: object.kind === "collection" ? "Collections" : "Tables",
              icon:
                object.kind === "collection" ? (
                  <Braces size={14} />
                ) : (
                  <Table2 size={14} />
                ),
              keywords: `${profile.name} ${db} ${schema.name} ${object.kind}`,
              run: () =>
                void (object.kind === "collection"
                  ? openMongoCollection(profile.id, db, object.name)
                  : openTableData(
                      profile.id,
                      db,
                      schema.name,
                      object.name,
                      object.kind === "view" ? "view" : "table",
                    )),
            });
          }
        }
      }
    }

    // Keep open tabs searchable too.
    for (const tab of tabs) {
      list.push({
        id: `activate-${tab.id}`,
        label: `Switch to ${tab.title}`,
        hint: tab.kind,
        group: "Open",
        icon: <Table2 size={14} />,
        keywords: "tab document",
        run: () => setActiveTabId(tab.id),
      });
    }

    return list;
  }, [
    activeConnectionId,
    activeTab,
    appInfo,
    connect,
    defaultDatabase,
    defaultSchema,
    notify,
    openDesigner,
    openMongoCollection,
    openQueryTab,
    openTableData,
    paletteOpen,
    profiles,
    setActiveTabId,
    refreshProfiles,
    requestTerminal,
    runtimes,
    setTerminalOpen,
    tabs,
    terminalOpen,
  ]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return commands.slice(0, 80);
    return commands
      .filter((command) =>
        `${command.label} ${command.hint ?? ""} ${command.group} ${command.keywords ?? ""}`
          .toLowerCase()
          .includes(needle),
      )
      .slice(0, 80);
  }, [commands, query]);

  useEffect(() => {
    setIndex((current) => Math.min(current, Math.max(0, filtered.length - 1)));
  }, [filtered.length]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!paletteOpen) return;
      if (event.key === "Escape") {
        event.preventDefault();
        setPaletteOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [paletteOpen, setPaletteOpen]);

  useEffect(() => {
    if (!paletteOpen) return;
    const item = listRef.current?.querySelector<HTMLElement>(
      `[data-palette-index="${index}"]`,
    );
    item?.scrollIntoView({ block: "nearest" });
  }, [index, paletteOpen]);

  if (!paletteOpen) return null;

  const runCommand = (command: Command | undefined) => {
    if (!command) return;
    setPaletteOpen(false);
    command.run();
  };

  return createPortal(
    <div
      className="palette-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) setPaletteOpen(false);
      }}
    >
      <div
        className="palette"
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setIndex((current) => (current + 1) % Math.max(1, filtered.length));
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            setIndex((current) =>
              filtered.length === 0
                ? 0
                : (current - 1 + filtered.length) % filtered.length,
            );
          } else if (event.key === "Enter") {
            event.preventDefault();
            runCommand(filtered[index]);
          } else if (event.key === "Tab") {
            // Only the search input is tabbable; keep focus there.
            event.preventDefault();
            inputRef.current?.focus();
          }
        }}
      >
        <div className="palette-input-row">
          <Search size={16} aria-hidden="true" />
          <input
            ref={inputRef}
            className="palette-input"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setIndex(0);
            }}
            placeholder="Search commands, tables, connections…"
            aria-label="Search commands"
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={
              filtered[index] ? `palette-item-${filtered[index].id}` : undefined
            }
            spellCheck={false}
          />
          <kbd className="kbd">esc</kbd>
        </div>
        <div className="palette-list" role="listbox" id="palette-list" ref={listRef}>
          {filtered.length === 0 ? (
            <div className="palette-empty">No commands match “{query}”.</div>
          ) : (
            filtered.map((command, commandIndex) => (
              <button
                key={command.id}
                id={`palette-item-${command.id}`}
                data-palette-index={commandIndex}
                type="button"
                role="option"
                aria-selected={commandIndex === index}
                className={clsx(
                  "palette-item",
                  commandIndex === index && "palette-item-active",
                )}
                onMouseEnter={() => setIndex(commandIndex)}
                onClick={() => runCommand(command)}
              >
                <span className="palette-icon">{command.icon}</span>
                <span className="palette-label">{command.label}</span>
                {command.hint ? <span className="palette-hint">{command.hint}</span> : null}
                <span className="palette-group">{command.group}</span>
              </button>
            ))
          )}
        </div>
        <div className="palette-foot">
          <span>
            <kbd className="kbd">↑</kbd>
            <kbd className="kbd">↓</kbd> navigate
          </span>
          <span>
            <kbd className="kbd">↵</kbd> run
          </span>
          <span className="spacer" />
          <span>{filtered.length} results</span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
