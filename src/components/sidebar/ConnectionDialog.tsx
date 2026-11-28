import { useMemo, useState } from "react";
import { CircleCheck, CircleExclamationPoint, LoaderCircle } from "lucide-react";
import {
  errorText,
  saveConnection,
  testConnection,
  toIpcError,
  type ConnectionInfo,
  type ConnectionInput,
  type ConnectionProfile,
  type Dialect,
  type IpcError,
  type SslMode,
} from "../../lib/ipc";
import { DIALECT_LIST, DIALECTS } from "../../lib/dialect";
import { Dialog } from "../ui/Dialog";
import { useApp } from "../../state/app";
import { useToast } from "../ui/Toast";

interface Props {
  profile: ConnectionProfile | null;
  onClose: () => void;
}

const COLORS = ["#e8a33d", "#6aa8d8", "#7fb87a", "#c98d9e", "#9aa5b4"];

interface FormState {
  name: string;
  dialect: Dialect;
  host: string;
  port: string;
  username: string;
  password: string;
  database: string;
  ssl: SslMode;
  color: string;
  readOnly: boolean;
}

function initialForm(profile: ConnectionProfile | null): FormState {
  if (!profile) {
    return {
      name: "",
      dialect: "mysql",
      host: "127.0.0.1",
      port: String(DIALECTS.mysql.defaultPort),
      username: "root",
      password: "",
      database: "",
      ssl: "prefer",
      color: COLORS[0],
      readOnly: false,
    };
  }
  return {
    name: profile.name,
    dialect: profile.dialect,
    host: profile.host,
    port: String(profile.port),
    username: profile.username,
    password: "",
    database: profile.database ?? "",
    ssl: profile.ssl,
    color: profile.color ?? COLORS[0],
    readOnly: profile.readOnly,
  };
}

export function ConnectionDialog({ profile, onClose }: Props) {
  const { refreshProfiles } = useApp();
  const { notify } = useToast();
  const [form, setForm] = useState<FormState>(() => initialForm(profile));
  const [portTouched, setPortTouched] = useState(profile !== null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ConnectionInfo | null>(null);
  const [testError, setTestError] = useState<IpcError | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const meta = DIALECTS[form.dialect];

  const input = useMemo<ConnectionInput>(
    () => ({
      id: profile?.id ?? null,
      name: form.name.trim(),
      dialect: form.dialect,
      host: form.host.trim(),
      port: Number(form.port),
      username: form.username,
      password: form.password.length > 0 ? form.password : null,
      database: form.database.trim() || null,
      ssl: form.ssl,
      color: form.color || null,
      readOnly: form.readOnly,
    }),
    [form, profile?.id],
  );

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
    setTestResult(null);
    setTestError(null);
    if (key === "name" || key === "host" || key === "port") {
      setFieldErrors((current) => {
        if (!current[key]) return current;
        const next = { ...current };
        delete next[key];
        return next;
      });
    }
  };

  const changeDialect = (dialect: Dialect) => {
    setForm((current) => ({
      ...current,
      dialect,
      port: portTouched ? current.port : String(DIALECTS[dialect].defaultPort),
      username:
        current.username === "" || current.username === "root"
          ? dialect === "postgres"
            ? "postgres"
            : dialect === "mongodb"
              ? "admin"
              : "root"
          : current.username,
    }));
    setTestResult(null);
    setTestError(null);
  };

  const validate = (): boolean => {
    const errors: Record<string, string> = {};
    if (!form.name.trim()) errors.name = "Give this connection a name.";
    if (!form.host.trim()) errors.host = "Host is required.";
    const port = Number(form.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      errors.port = "Port must be 1–65535.";
    }
    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const runTest = async () => {
    if (!validate()) return;
    setTesting(true);
    setTestError(null);
    setTestResult(null);
    try {
      const result = await testConnection(input);
      setTestResult(result);
    } catch (error) {
      setTestError(toIpcError(error));
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    if (!validate()) return;
    setSaving(true);
    try {
      const saved = await saveConnection(input);
      await refreshProfiles();
      notify(
        profile ? `Saved ${saved.name}.` : `Added ${saved.name}. Double-click it to connect.`,
        "success",
      );
      onClose();
    } catch (error) {
      const ipcError = toIpcError(error);
      setTestError(ipcError);
      notify("Could not save the connection.", "error", ipcError.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      title={profile ? "Edit connection" : "New connection"}
      subtitle={
        profile
          ? "Leave the password empty to keep the saved one."
          : "Passwords go to the OS keychain, never to the profile file."
      }
      onClose={onClose}
      width={560}
      busy={saving || testing}
      footer={
        <>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => void runTest()}
            disabled={saving || testing}
          >
            {testing ? <LoaderCircle size={13} className="spin" /> : null}
            {testing ? "Testing…" : "Test connection"}
          </button>
          <span className="dialog-foot-spacer" />
          <button type="button" className="btn" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void save()}
            disabled={saving || testing}
          >
            {saving ? "Saving…" : profile ? "Save changes" : "Add connection"}
          </button>
        </>
      }
    >
      <div className="form-grid">
        <label className="field field-span-2">
          <span className="field-label">Name</span>
          <input
            className="input"
            value={form.name}
            onChange={(event) => set("name", event.target.value)}
            placeholder="Local MySQL"
            data-autofocus
            aria-invalid={Boolean(fieldErrors.name)}
          />
          {fieldErrors.name ? <span className="field-error">{fieldErrors.name}</span> : null}
        </label>

        <label className="field">
          <span className="field-label">Dialect</span>
          <select
            className="input"
            value={form.dialect}
            onChange={(event) => changeDialect(event.target.value as Dialect)}
          >
            {DIALECT_LIST.map((dialect) => (
              <option key={dialect.id} value={dialect.id}>
                {dialect.label}
              </option>
            ))}
          </select>
        </label>

        <label className="field">
          <span className="field-label">SSL</span>
          <select
            className="input"
            value={form.ssl}
            onChange={(event) => set("ssl", event.target.value as SslMode)}
          >
            <option value="disable">Disable</option>
            <option value="prefer">Prefer</option>
            <option value="require">Require</option>
          </select>
        </label>

        <label className="field">
          <span className="field-label">Host</span>
          <input
            className="input"
            value={form.host}
            onChange={(event) => set("host", event.target.value)}
            spellCheck={false}
            aria-invalid={Boolean(fieldErrors.host)}
          />
          {fieldErrors.host ? <span className="field-error">{fieldErrors.host}</span> : null}
        </label>

        <label className="field">
          <span className="field-label">Port</span>
          <input
            className="input"
            value={form.port}
            inputMode="numeric"
            onChange={(event) => {
              setPortTouched(true);
              set("port", event.target.value.replace(/[^\d]/g, ""));
            }}
            aria-invalid={Boolean(fieldErrors.port)}
          />
          {fieldErrors.port ? <span className="field-error">{fieldErrors.port}</span> : null}
        </label>

        <label className="field">
          <span className="field-label">Username</span>
          <input
            className="input"
            value={form.username}
            onChange={(event) => set("username", event.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
        </label>

        <label className="field">
          <span className="field-label">Password</span>
          <input
            className="input"
            type="password"
            value={form.password}
            onChange={(event) => set("password", event.target.value)}
            placeholder={profile ? "Unchanged" : ""}
            autoComplete="new-password"
          />
        </label>

        <label className="field field-span-2">
          <span className="field-label">
            {meta.namespaceLabel === "schema" ? "Database (fixed at connect)" : "Default database"}
          </span>
          <input
            className="input"
            value={form.database}
            onChange={(event) => set("database", event.target.value)}
            placeholder={meta.mongo ? "test" : "optional"}
            spellCheck={false}
          />
        </label>

        <div className="field">
          <span className="field-label">Colour</span>
          <div className="swatch-row" role="group" aria-label="Connection colour">
            {COLORS.map((color) => (
              <button
                key={color}
                type="button"
                className={`swatch ${form.color === color ? "swatch-active" : ""}`}
                style={{ background: color }}
                aria-label={`Use colour ${color}`}
                aria-pressed={form.color === color}
                onClick={() => set("color", color)}
              />
            ))}
            <button
              type="button"
              className={`swatch swatch-none ${form.color === "" ? "swatch-active" : ""}`}
              aria-label="No colour"
              aria-pressed={form.color === ""}
              onClick={() => set("color", "")}
            />
          </div>
        </div>

        <label className="checkbox-field field-span-2">
          <input
            type="checkbox"
            checked={form.readOnly}
            onChange={(event) => set("readOnly", event.target.checked)}
          />
          <span>
            <strong>Read-only</strong>
            <span className="field-hint">
              Refuses writes in Rust. The UI also disables editing surfaces.
            </span>
          </span>
        </label>
      </div>

      {testing ? (
        <div className="test-result test-pending" role="status">
          <LoaderCircle size={14} className="spin" />
          <span>Opening a session and reading the server version…</span>
        </div>
      ) : null}

      {testResult ? (
        <div className="test-result test-ok" role="status">
          <CircleCheck size={14} />
          <div>
            <span className="test-title">
              Connected in {Math.round(testResult.latencyMs)} ms
            </span>
            <span className="test-detail">
              {testResult.serverVersion} · {testResult.databases.length}{" "}
              {testResult.namespaceLabel}
              {testResult.databases.length === 1 ? "" : "s"} visible
            </span>
          </div>
        </div>
      ) : null}

      {testError ? (
        <div className="test-result test-error" role="alert">
          <CircleExclamationPoint size={14} />
          <div>
            <span className="test-title">{errorText(testError)}</span>
            {testError.detail ? <span className="test-detail">{testError.detail}</span> : null}
          </div>
        </div>
      ) : null}
    </Dialog>
  );
}
