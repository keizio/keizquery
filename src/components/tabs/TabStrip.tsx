import { useEffect, useRef, useState } from "react";
import {
  Braces,
  Ellipsis,
  FileCode,
  PencilRuler,
  Table2,
  Network,
  X,
} from "lucide-react";
import clsx from "clsx";
import { useApp, type DocTab } from "../../state/app";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { ContextMenu, type MenuItem } from "../ui/ContextMenu";

function TabIcon({ tab }: { tab: DocTab }) {
  switch (tab.kind) {
    case "query":
      return <FileCode size={13} aria-hidden="true" />;
    case "table-data":
      return <Table2 size={13} aria-hidden="true" />;
    case "designer":
      return <PencilRuler size={13} aria-hidden="true" />;
    case "mongo-collection":
      return <Braces size={13} aria-hidden="true" />;
    case "er-diagram":
      return <Network size={13} aria-hidden="true" />;
  }
}

function tabKindLabel(tab: DocTab): string {
  switch (tab.kind) {
    case "query":
      return "Query";
    case "table-data":
      return "Table data";
    case "designer":
      return "Table designer";
    case "mongo-collection":
      return "Collection";
    case "er-diagram":
      return "Relationships";
  }
}

export function TabStrip() {
  const { tabs, activeTabId, setActiveTabId, closeTab } = useApp();
  const [pendingClose, setPendingClose] = useState<DocTab | null>(null);
  const [overflow, setOverflow] = useState<{ x: number; y: number } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const active = listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    active?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeTabId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "w") return;
      if (document.querySelector(".dialog-backdrop, .palette-backdrop, .context-menu")) return;
      if (!activeTabId) return;
      const target = tabs.find((tab) => tab.id === activeTabId);
      if (!target) return;
      event.preventDefault();
      if (target.dirty) setPendingClose(target);
      else closeTab(target.id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeTabId, closeTab, tabs]);

  const requestClose = (tab: DocTab) => {
    if (tab.dirty) setPendingClose(tab);
    else closeTab(tab.id);
  };

  const onKeyDown = (event: React.KeyboardEvent, index: number) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const delta = event.key === "ArrowRight" ? 1 : -1;
    const next = tabs[(index + delta + tabs.length) % tabs.length];
    if (next) {
      setActiveTabId(next.id);
      window.requestAnimationFrame(() => {
        document.querySelector<HTMLElement>(`[data-tab-id="${next.id}"]`)?.focus();
      });
    }
  };

  const overflowItems: MenuItem[] = tabs.map((tab) => ({
    label: tab.title,
    icon: <TabIcon tab={tab} />,
    hint: tab.dirty ? "●" : tabKindLabel(tab),
    onSelect: () => setActiveTabId(tab.id),
  }));

  return (
    <div className="tabstrip">
      <div className="tabscroll" ref={scrollRef}>
        <div className="tablist" role="tablist" aria-label="Open documents" ref={listRef}>
          {tabs.map((tab, index) => (
            <div
              key={tab.id}
              role="tab"
              data-tab-id={tab.id}
              aria-selected={tab.id === activeTabId}
              tabIndex={tab.id === activeTabId ? 0 : -1}
              className={clsx("tab", tab.id === activeTabId && "tab-active")}
              title={`${tab.title} — ${tabKindLabel(tab)}`}
              onClick={() => setActiveTabId(tab.id)}
              onAuxClick={(event) => {
                if (event.button === 1) {
                  event.preventDefault();
                  requestClose(tab);
                }
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  setActiveTabId(tab.id);
                }
                onKeyDown(event, index);
              }}
            >
              <span className="tab-icon">
                <TabIcon tab={tab} />
              </span>
              <span className="tab-label">{tab.title}</span>
              {tab.dirty ? (
                <span className="tab-dirty" aria-label="Unsaved changes">
                  ●
                </span>
              ) : null}
              <button
                type="button"
                className="tab-close"
                aria-label={`Close ${tab.title}`}
                tabIndex={tab.id === activeTabId ? 0 : -1}
                onClick={(event) => {
                  event.stopPropagation();
                  requestClose(tab);
                }}
              >
                <X size={12} />
              </button>
            </div>
          ))}
        </div>
      </div>
      {tabs.length > 0 ? (
        <button
          type="button"
          className="tab-overflow-button"
          aria-label="Show all tabs"
          aria-haspopup="menu"
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            setOverflow({ x: rect.right - 220, y: rect.bottom });
          }}
        >
          <Ellipsis size={14} />
        </button>
      ) : null}
      {overflow ? (
        <ContextMenu
          x={overflow.x}
          y={overflow.y}
          items={overflowItems}
          onClose={() => setOverflow(null)}
          label="All tabs"
        />
      ) : null}
      {pendingClose ? (
        <ConfirmDialog
          title={`Close “${pendingClose.title}”?`}
          confirmLabel="Close tab"
          message={
            pendingClose.kind === "query" || pendingClose.kind === "designer" || pendingClose.kind === "table-data"
              ? "This tab has unsaved changes. Closing discards them; nothing has been sent to the database."
              : "Close this tab?"
          }
          details={
            <span className="confirm-mono">
              {pendingClose.kind === "designer"
                ? "Designer edits are local until you press Apply."
                : pendingClose.kind === "table-data"
                  ? "Staged cell edits, inserts and deletes are discarded."
                  : "The SQL draft is discarded."}
            </span>
          }
          onConfirm={() => {
            closeTab(pendingClose.id);
            setPendingClose(null);
          }}
          onClose={() => setPendingClose(null)}
        />
      ) : null}
    </div>
  );
}
