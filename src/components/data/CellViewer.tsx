import { useMemo, useState } from "react";
import { Check, Copy } from "lucide-react";
import { cellKindLabel, cellText } from "../../lib/cells";
import type { Cell } from "../../lib/ipc";
import { copyText } from "../../lib/clipboard";
import { Dialog } from "../ui/Dialog";
import { useToast } from "../ui/Toast";

export interface ViewerCell {
  cell: Cell;
  column: string;
  typeName?: string;
}

export function CellViewer({ value, onClose }: { value: ViewerCell; onClose: () => void }) {
  const { notify } = useToast();
  const [copied, setCopied] = useState(false);

  const content = useMemo(() => {
    const cell = value.cell;
    if (cell.k === "null") return "NULL";
    if (cell.k === "json") {
      try {
        return JSON.stringify(cell.v, null, 2);
      } catch {
        return String(cell.v);
      }
    }
    return cellText(cell);
  }, [value.cell]);

  const kind = cellKindLabel(value.cell);
  const length = value.cell.k === "text" ? value.cell.v.length : content.length;

  const copy = async (text: string) => {
    try {
      await copyText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch (error) {
      notify("Copy failed.", "error", String(error));
    }
  };

  return (
    <Dialog
      title={value.column}
      subtitle={
        <>
          {value.typeName ? <span className="mono">{value.typeName}</span> : null}
          {value.typeName ? " · " : null}
          {kind}
          {value.cell.k !== "null" ? ` · ${length.toLocaleString()} chars` : ""}
        </>
      }
      onClose={onClose}
      width={720}
      footer={
        <>
          {value.cell.k === "bytes" ? (
            <span className="dialog-foot-note">
              Binary value shown as base64; copy it byte-for-byte.
            </span>
          ) : (
            <span className="dialog-foot-note">
              {value.cell.k === "null"
                ? "NULL is not an empty string."
                : "Copy keeps the exact value."}
            </span>
          )}
          <span className="dialog-foot-spacer" />
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void copy(content)}
          >
            {copied ? <Check size={13} /> : <Copy size={13} />}
            {copied ? "Copied" : "Copy value"}
          </button>
        </>
      }
    >
      {value.cell.k === "null" ? (
        <div className="null-viewer">
          <span className="null-badge">NULL</span>
          <p>
            This cell has no value. It is different from an empty string, which would show as
            <code>""</code>.
          </p>
        </div>
      ) : value.cell.k === "bytes" ? (
        <div className="bytes-viewer">
          <span className="null-badge">BASE64</span>
          <pre className="mono viewer-pre">{value.cell.v}</pre>
        </div>
      ) : (
        <pre className="mono viewer-pre">{content}</pre>
      )}
    </Dialog>
  );
}
