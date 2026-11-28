import { useState, type ReactNode } from "react";
import { CircleExclamationPoint } from "lucide-react";
import { Dialog } from "./Dialog";

interface ConfirmDialogProps {
  title: string;
  message: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "danger" | "default";
  busy?: boolean;
  requireText?: string;
  requireHint?: ReactNode;
  details?: ReactNode;
  onConfirm: () => void;
  onClose: () => void;
}

export function ConfirmDialog({
  title,
  message,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  tone = "default",
  busy = false,
  requireText,
  requireHint,
  details,
  onConfirm,
  onClose,
}: ConfirmDialogProps) {
  const [typed, setTyped] = useState("");
  const matches = requireText === undefined || typed === requireText;

  return (
    <Dialog
      title={title}
      onClose={onClose}
      busy={busy}
      width={480}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`btn ${tone === "danger" ? "btn-danger" : "btn-primary"}`}
            onClick={onConfirm}
            disabled={busy || !matches}
          >
            {busy ? "Working…" : confirmLabel}
          </button>
        </>
      }
    >
      <div className={`confirm-body ${tone === "danger" ? "confirm-danger" : ""}`}>
        {tone === "danger" ? (
          <span className="confirm-icon" aria-hidden="true">
            <CircleExclamationPoint size={18} />
          </span>
        ) : null}
        <div className="confirm-copy">{message}</div>
      </div>
      {details ? <div className="confirm-details">{details}</div> : null}
      {requireText !== undefined ? (
        <label className="field confirm-typed">
          <span className="field-label">
            {requireHint ?? (
              <>
                Type <strong>{requireText}</strong> to confirm
              </>
            )}
          </span>
          <input
            className="input"
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && matches && !busy) {
                event.preventDefault();
                onConfirm();
              }
            }}
            autoComplete="off"
            spellCheck={false}
            data-autofocus
          />
        </label>
      ) : null}
    </Dialog>
  );
}
