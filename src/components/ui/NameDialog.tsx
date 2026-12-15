import { useState, type FormEvent } from "react";
import type { IpcError } from "../../lib/ipc";
import { Dialog } from "./Dialog";

interface Props {
  title: string;
  subtitle?: string;
  initialName: string;
  submitLabel: string;
  saving: boolean;
  error: IpcError | null;
  onSubmit: (name: string) => void;
  onClose: () => void;
}

export function NameDialog({
  title,
  subtitle,
  initialName,
  submitLabel,
  saving,
  error,
  onSubmit,
  onClose,
}: Props) {
  const [name, setName] = useState(initialName);
  const trimmed = name.trim();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (saving || !trimmed) return;
    onSubmit(trimmed);
  };

  return (
    <Dialog
      title={title}
      subtitle={subtitle}
      onClose={onClose}
      width={430}
      busy={saving}
      footer={
        <>
          <span className="dialog-foot-spacer" />
          <button type="button" className="btn" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              if (!saving && trimmed) onSubmit(trimmed);
            }}
            disabled={saving || !trimmed}
          >
            {saving ? "Saving…" : submitLabel}
          </button>
        </>
      }
    >
      <form className="form-grid" onSubmit={submit}>
        <label className="field field-span-2">
          <span className="field-label">Name</span>
          <input
            className="input"
            value={name}
            onChange={(event) => setName(event.target.value)}
            autoFocus
            spellCheck={false}
            aria-invalid={Boolean(error)}
          />
          {error ? (
            <span className="field-error">{error.message}</span>
          ) : null}
        </label>
      </form>
    </Dialog>
  );
}
