import { useCallback, useEffect, useRef, useState } from "react";
import { Download, LoaderCircle, RefreshCw, ZoomIn, ZoomOut } from "lucide-react";
import {
  getSchemaGraph,
  toIpcError,
  type IpcError,
  type SchemaGraph,
} from "../../lib/ipc";
import type { ErDocTab } from "../../state/app";
import { useApp } from "../../state/app";
import { EmptyState, ErrorState } from "../ui/Feedback";

const NODE_WIDTH = 240;
const HEADER = 28;
const ROW = 18;

interface Point {
  x: number;
  y: number;
}

function nodeHeight(columns: number): number {
  return HEADER + columns * ROW + 10;
}

export function ErTab({ tab }: { tab: ErDocTab }) {
  const { profiles } = useApp();
  const profile = profiles.find((entry) => entry.id === tab.connectionId);
  const [graph, setGraph] = useState<SchemaGraph | null>(null);
  const [error, setError] = useState<IpcError | null>(null);
  const [loading, setLoading] = useState(false);
  const [positions, setPositions] = useState<Record<string, Point>>({});
  const [zoom, setZoom] = useState(1);
  const svgRef = useRef<SVGSVGElement>(null);
  const dragRef = useRef<{ name: string; offsetX: number; offsetY: number } | null>(null);

  const layout = useCallback((next: SchemaGraph) => {
    const columns = Math.max(1, Math.ceil(Math.sqrt(next.tables.length)));
    const positions: Record<string, Point> = {};
    next.tables.forEach((table, index) => {
      positions[table.name] = {
        x: 40 + (index % columns) * (NODE_WIDTH + 70),
        y: 40 + Math.floor(index / columns) * 220,
      };
    });
    setPositions(positions);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await getSchemaGraph(tab.connectionId, tab.database, tab.schema);
      setGraph(next);
      layout(next);
    } catch (caught) {
      setError(toIpcError(caught));
    } finally {
      setLoading(false);
    }
  }, [layout, tab.connectionId, tab.database, tab.reload, tab.schema]);

  useEffect(() => {
    void load();
  }, [load]);

  const startDrag = (event: React.PointerEvent, name: string) => {
    event.preventDefault();
    const point = positions[name];
    if (!point) return;
    dragRef.current = {
      name,
      offsetX: event.clientX / zoom - point.x,
      offsetY: event.clientY / zoom - point.y,
    };
    const move = (moveEvent: PointerEvent) => {
      if (!dragRef.current) return;
      const { name, offsetX, offsetY } = dragRef.current;
      setPositions((current) => ({
        ...current,
        [name]: { x: moveEvent.clientX / zoom - offsetX, y: moveEvent.clientY / zoom - offsetY },
      }));
    };
    const up = () => {
      dragRef.current = null;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const download = (data: Blob, name: string) => {
    const url = URL.createObjectURL(data);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = name;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const exportSvg = () => {
    if (!svgRef.current) return;
    const markup = `<?xml version="1.0" encoding="UTF-8"?>\n${svgRef.current.outerHTML}`;
    download(new Blob([markup], { type: "image/svg+xml" }), `${tab.schema}-relationships.svg`);
  };

  const exportPng = () => {
    if (!svgRef.current) return;
    const markup = svgRef.current.outerHTML;
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = image.width || 1400;
      canvas.height = image.height || 900;
      const context = canvas.getContext("2d");
      if (!context) return;
      context.fillStyle = "#0f1115";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0);
      canvas.toBlob((blob) => {
        if (blob) download(blob, `${tab.schema}-relationships.png`);
      });
    };
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
  };

  if (error) return <ErrorState error={error} onRetry={() => void load()} />;

  if (loading && !graph) {
    return (
      <div className="doc er-doc">
        <div className="er-loading">
          <LoaderCircle size={18} className="spin" /> Loading relationships…
        </div>
      </div>
    );
  }

  if (!graph || graph.tables.length === 0) {
    return (
      <div className="doc er-doc">
        <EmptyState
          title="No tables to diagram"
          message="This schema has no tables with relationships."
          action={
            <button type="button" className="btn btn-sm" onClick={() => void load()}>
              <RefreshCw size={12} /> Refresh
            </button>
          }
        />
      </div>
    );
  }

  const maxX = Math.max(
    ...graph.tables.map((table) => (positions[table.name]?.x ?? 0) + NODE_WIDTH),
  );
  const maxY = Math.max(
    ...graph.tables.map(
      (table) => (positions[table.name]?.y ?? 0) + nodeHeight(table.columns.length),
    ),
  );

  return (
    <div className="doc er-doc">
      <div className="doc-toolbar">
        <span className="doc-context">
          <span className="doc-context-name">{profile?.name ?? "Connection"}</span>
          <span className="doc-context-sep">/</span>
          <span className="mono">
              {tab.schema === tab.database ? tab.database : `${tab.database} / ${tab.schema}`}
            </span>
          <span className="mini-badge">read-only</span>
        </span>
        <span className="spacer" />
        {graph.truncated ? <span className="mini-badge">first 200 tables</span> : null}
        <button type="button" className="icon-button" aria-label="Zoom out" onClick={() => setZoom((z) => Math.max(0.4, z - 0.1))}>
          <ZoomOut size={14} />
        </button>
        <span className="tree-count">{Math.round(zoom * 100)}%</span>
        <button type="button" className="icon-button" aria-label="Zoom in" onClick={() => setZoom((z) => Math.min(2, z + 0.1))}>
          <ZoomIn size={14} />
        </button>
        <button type="button" className="btn btn-sm" onClick={() => void load()}>
          <RefreshCw size={12} /> Refresh
        </button>
        <button type="button" className="btn btn-sm" onClick={exportSvg}>
          <Download size={12} /> SVG
        </button>
        <button type="button" className="btn btn-sm" onClick={exportPng}>
          <Download size={12} /> PNG
        </button>
      </div>
      <div className="er-canvas">
        <svg
          ref={svgRef}
          width={Math.max(1200, maxX + 80) * zoom}
          height={Math.max(700, maxY + 80) * zoom}
          viewBox={`0 0 ${Math.max(1200, maxX + 80)} ${Math.max(700, maxY + 80)}`}
          role="img"
          aria-label={`Relationship diagram for ${tab.database}.${tab.schema}`}
        >
          <defs>
            <marker id="er-arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
              <path d="M0,0 L8,4 L0,8 z" fill="#6aa8d8" />
            </marker>
          </defs>
          {graph.relationships.map((relationship, index) => {
            const from = positions[relationship.fromTable];
            const to = positions[relationship.toTable];
            if (!from || !to) return null;
            const fromTable = graph.tables.find((table) => table.name === relationship.fromTable);
            const toTable = graph.tables.find((table) => table.name === relationship.toTable);
            const fromY =
              from.y +
              HEADER +
              Math.max(
                0,
                (fromTable?.columns.findIndex((column) =>
                  relationship.fromColumns.includes(column.name),
                ) ?? 0) *
                  ROW,
              ) +
              ROW / 2;
            const toY =
              to.y +
              HEADER +
              Math.max(
                0,
                (toTable?.columns.findIndex((column) =>
                  relationship.toColumns.includes(column.name),
                ) ?? 0) *
                  ROW,
              ) +
              ROW / 2;
            const fromX = from.x < to.x ? from.x + NODE_WIDTH : from.x;
            const toX = from.x < to.x ? to.x : to.x + NODE_WIDTH;
            const bend = Math.max(40, Math.abs(toX - fromX) / 2);
            return (
              <path
                key={`${relationship.name}-${index}`}
                d={`M ${fromX} ${fromY} C ${fromX + (from.x < to.x ? bend : -bend)} ${fromY}, ${toX + (from.x < to.x ? -bend : bend)} ${toY}, ${toX} ${toY}`}
                className="er-edge"
                markerEnd="url(#er-arrow)"
              />
            );
          })}
          {graph.tables.map((table) => {
            const point = positions[table.name] ?? { x: 0, y: 0 };
            const height = nodeHeight(table.columns.length);
            return (
              <g
                key={table.name}
                transform={`translate(${point.x}, ${point.y})`}
                onPointerDown={(event) => startDrag(event, table.name)}
                className="er-node"
              >
                <rect width={NODE_WIDTH} height={height} rx={6} className="er-node-box" />
                <rect width={NODE_WIDTH} height={HEADER} rx={6} className="er-node-head" />
                <text x={10} y={18} className="er-node-title">
                  {table.name}
                </text>
                {table.columns.map((column, index) => (
                  <g key={column.name} transform={`translate(0, ${HEADER + index * ROW})`}>
                    <text x={12} y={13} className="er-col-name">
                      {column.primaryKey ? "PK " : ""}
                      {column.name}
                    </text>
                    <text x={NODE_WIDTH - 10} y={13} textAnchor="end" className="er-col-type">
                      {column.typeName}
                    </text>
                  </g>
                ))}
              </g>
            );
          })}
        </svg>
      </div>
      {graph.truncated ? (
        <div className="notice-bar">
          Showing the first 200 tables; split the schema to see the rest.
        </div>
      ) : null}
    </div>
  );
}
