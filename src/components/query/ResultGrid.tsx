import { useState } from "react";
import { Columns3, Copy, Eye, FileBraces, Pencil, Table2 } from "lucide-react";
import clsx from "clsx";
import {
  cellClassName,
  cellText,
  rowToCsv,
  rowToJson,
  bytesPreview,
} from "../../lib/cells";
import type { Cell, ResultColumn } from "../../lib/ipc";
import { copyText } from "../../lib/clipboard";
import { truncate } from "../../lib/format";
import { useToast } from "../ui/Toast";
import { ContextMenu, type MenuItem } from "../ui/ContextMenu";
import { EmptyState } from "../ui/Feedback";
import { CellViewer, type ViewerCell } from "../data/CellViewer";

interface Props {
  columns: ResultColumn[];
  rows: Cell[][];
  rowOffset?: number;
  emptyTitle?: string;
  emptyMessage?: string;
  onEditRow?: (rowIndex: number) => void;
}

interface CellMenu {
  x: number;
  y: number;
  rowIndex: number;
  cellIndex: number;
}

function previewText(cell: Cell, typeName?: string): string {
  if (cell.k === "bytes") return `[base64] ${bytesPreview(cell.v, 24)}`;
  const text = cellText(cell);
  if (typeName && /json/i.test(typeName)) return truncate(text, 120);
  return text;
}

export function ResultGrid({
  columns,
  rows,
  rowOffset = 0,
  emptyTitle = "No rows",
  emptyMessage = "The statement returned no rows.",
  onEditRow,
}: Props) {
  const { notify } = useToast();
  const [menu, setMenu] = useState<CellMenu | null>(null);
  const [viewer, setViewer] = useState<ViewerCell | null>(null);

  if (columns.length === 0) {
    return (
      <EmptyState
        icon={<Table2 size={24} />}
        title="No result set"
        message="A write statement can return affected rows without columns."
      />
    );
  }

  if (rows.length === 0) {
    return (
      <EmptyState
        icon={<Columns3 size={24} />}
        title={emptyTitle}
        message={emptyMessage}
      />
    );
  }

  const copy = async (text: string, label: string) => {
    try {
      await copyText(text);
      notify(`${label} copied.`, "success");
    } catch (error) {
      notify("Copy failed.", "error", String(error));
    }
  };

  const menuItems: MenuItem[] = menu
    ? [
        ...(onEditRow
          ? [
              {
                label: "Edit row",
                icon: <Pencil size={13} />,
                onSelect: () => onEditRow(menu.rowIndex),
              },
              { label: "", separator: true },
            ]
          : []),
        {
          label: "View cell",
          icon: <Eye size={13} />,
          onSelect: () =>
            setViewer({
              cell: rows[menu.rowIndex][menu.cellIndex],
              column: columns[menu.cellIndex]?.name ?? "cell",
              typeName: columns[menu.cellIndex]?.typeName,
            }),
        },
        {
          label: "Copy cell",
          icon: <Copy size={13} />,
          onSelect: () => {
            const cell = rows[menu.rowIndex][menu.cellIndex];
            void copy(cell.k === "null" ? "NULL" : cellText(cell), "Cell");
          },
        },
        { label: "", separator: true },
        {
          label: "Copy row as CSV",
          icon: <Table2 size={13} />,
          onSelect: () => void copy(rowToCsv(columns, rows[menu.rowIndex]), "Row"),
        },
        {
          label: "Copy row as JSON",
          icon: <FileBraces size={13} />,
          onSelect: () => void copy(rowToJson(columns, rows[menu.rowIndex]), "Row"),
        },
      ]
    : [];

  return (
    <>
      <div className="grid-scroll">
        <table className="data-grid result-grid" aria-label="Query result">
          <thead>
            <tr>
              <th className="rownum-col" scope="col">
                #
              </th>
              {columns.map((column) => (
                <th key={column.name} scope="col" title={`${column.name} · ${column.typeName}`}>
                  <span className="th-name">{column.name}</span>
                  <span className="th-type">{column.typeName}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                <td className="rownum-col">{rowOffset + rowIndex + 1}</td>
                {columns.map((column, cellIndex) => {
                  const cell = row[cellIndex];
                  const text = previewText(cell ?? { k: "null" }, column.typeName);
                  return (
                    <td
                      key={column.name}
                      className={clsx(
                        "data-cell",
                        cellClassName(cell),
                        cell?.k === "json" && "cell-json-preview",
                      )}
                      title={cell?.k === "null" ? "NULL" : text}
                      onDoubleClick={() =>
                        setViewer({
                          cell: cell ?? { k: "null" },
                          column: column.name,
                          typeName: column.typeName,
                        })
                      }
                      onContextMenu={(event) => {
                        event.preventDefault();
                        setMenu({
                          x: event.clientX,
                          y: event.clientY,
                          rowIndex,
                          cellIndex,
                        });
                      }}
                    >
                      {cell?.k === "null" ? (
                        <span className="null-cell" aria-label="NULL">
                          NULL
                        </span>
                      ) : (
                        text
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {menu ? (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={menuItems}
          onClose={() => setMenu(null)}
          label={`Cell ${columns[menu.cellIndex]?.name ?? ""} actions`}
        />
      ) : null}

      {viewer ? <CellViewer value={viewer} onClose={() => setViewer(null)} /> : null}
    </>
  );
}
