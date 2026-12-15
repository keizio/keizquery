import { useMemo, useState } from "react";
import {
  CircleCheck,
  CircleExclamationPoint,
  Link2,
  LoaderCircle,
} from "lucide-react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  errorText,
  probeSshHostKey,
  saveConnection,
  testConnection,
  toIpcError,
  type ConnectionInfo,
  type ConnectionInput,
  type ConnectionProfile,
  type Dialect,
  type IpcError,
  type SshAuth,
  type SshHostKeyInfo,
  type SslFiles,
  type SslMode,
} from "../../lib/ipc";
import { DIALECT_LIST, DIALECTS } from "../../lib/dialect";
import { parseConnectionString } from "../../lib/connection-string";
import { Dialog } from "../ui/Dialog";
import { useApp } from "../../state/app";
import { useToast } from "../ui/Toast";

interface Props {
  profile: ConnectionProfile | null;
  onClose: () => void;
}

type EntryMode = "fields" | "uri";

const COLORS = ["#e8a33d", "#6aa8d8", "#7fb87a", "#c98d9e", "#9aa5b4"];

function sslFilesInput(form: FormState): SslFiles | null {
  const caPath = form.sslCaPath.trim();
  const clientCertPath = form.sslClientCertPath.trim();
  const clientKeyPath = form.sslClientKeyPath.trim();
  if (!caPath && !clientCertPath && !clientKeyPath) return null;
  return {
    caPath: caPath || null,
    clientCertPath: clientCertPath || null,
    clientKeyPath: clientKeyPath || null,
  };
}

interface SslFileRowProps {
  label: string;
  hint: string;
  value: string;
  onChange: (value: string) => void;
  onBrowse: () => void;
  onClear: () => void;
}

function SslFileRow({
  label,
  hint,
  value,
  onChange,
  onBrowse,
  onClear,
}: SslFileRowProps) {
  return (
    <label className="field field-span-2">
      <span className="field-label">
        {label} <span className="field-hint">{hint}</span>
      </span>
      <div className="builder-row">
        <input
          className="input mono"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder="not set"
          spellCheck={false}
        />
        <button type="button" className="btn btn-sm" onClick={onBrowse}>
          Browse…
        </button>
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          onClick={onClear}
          disabled={!value}
        >
          Clear
        </button>
      </div>
    </label>
  );
}

interface FormState {
  name: string;
  dialect: Dialect;
  host: string;
  port: string;
  username: string;
  password: string;
  database: string;
  ssl: SslMode;
  sslCaPath: string;
  sslClientCertPath: string;
  sslClientKeyPath: string;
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
      sslCaPath: "",
      sslClientCertPath: "",
      sslClientKeyPath: "",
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
    sslCaPath: profile.sslFiles?.caPath ?? "",
    sslClientCertPath: profile.sslFiles?.clientCertPath ?? "",
    sslClientKeyPath: profile.sslFiles?.clientKeyPath ?? "",
    color: profile.color ?? COLORS[0],
    readOnly: profile.readOnly,
  };
}

export function ConnectionDialog({ profile, onClose }: Props) {
  const { refreshProfiles } = useApp();
  const { notify } = useToast();
  const [form, setForm] = useState<FormState>(() => initialForm(profile));
  const [mode, setMode] = useState<EntryMode>(profile?.connectionString ? "uri" : "fields");
  const [uriText, setUriText] = useState(profile?.connectionString ?? "");
  const [portTouched, setPortTouched] = useState(profile !== null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ConnectionInfo | null>(null);
  const [testError, setTestError] = useState<IpcError | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [sshEnabled, setSshEnabled] = useState(profile?.ssh?.enabled ?? false);
  const [sshHost, setSshHost] = useState(profile?.ssh?.host ?? "");
  const [sshPort, setSshPort] = useState(String(profile?.ssh?.port ?? 22));
  const [sshUsername, setSshUsername] = useState(profile?.ssh?.username ?? "");
  const [sshAuth, setSshAuth] = useState<SshAuth>(profile?.ssh?.auth ?? "password");
  const [sshKeyPath, setSshKeyPath] = useState(profile?.ssh?.keyPath ?? "");
  const [sshRemoteHost, setSshRemoteHost] = useState(profile?.ssh?.remoteHost ?? "");
  const [sshRemotePort, setSshRemotePort] = useState(
    profile?.ssh?.remotePort ? String(profile.ssh.remotePort) : "",
  );
  const [sshPassword, setSshPassword] = useState("");
  const [sshPassphrase, setSshPassphrase] = useState("");
  const [sshFingerprint, setSshFingerprint] = useState(
    profile?.ssh?.hostKeyFingerprint ?? "",
  );
  const [probeResult, setProbeResult] = useState<SshHostKeyInfo | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [probing, setProbing] = useState(false);

  const parsed = useMemo(() => parseConnectionString(uriText), [uriText]);
  const uriValue = parsed.value;
  const uriError = uriText.trim() ? parsed.error : null;
  const effectiveDialect = mode === "uri" ? (uriValue?.dialect ?? form.dialect) : form.dialect;
  const meta = DIALECTS[effectiveDialect];
  const srv = mode === "uri" && Boolean(uriValue?.srv);

  const input = useMemo<ConnectionInput>(
    () => ({
      id: profile?.id ?? null,
      name: form.name.trim(),
      dialect: effectiveDialect,
      host: mode === "uri" ? (uriValue?.host ?? form.host.trim()) : form.host.trim(),
      port:
        mode === "uri"
          ? (uriValue?.port ?? Number(form.port))
          : Number(form.port),
      username: mode === "uri" ? (uriValue?.username ?? form.username) : form.username,
      password: form.password.length > 0 ? form.password : null,
      database:
        mode === "uri"
          ? (uriValue?.database ?? (form.database.trim() || null))
          : form.database.trim() || null,
      ssl: mode === "uri" ? (uriValue?.ssl ?? form.ssl) : form.ssl,
      sslFiles: sslFilesInput(form),
      color: form.color || null,
      readOnly: form.readOnly,
      connectionString: mode === "uri" ? uriText.trim() : null,
      ssh: sshEnabled
        ? {
            enabled: true,
            host: sshHost.trim(),
            port: Number(sshPort) || 22,
            username: sshUsername.trim(),
            auth: sshAuth,
            keyPath: sshKeyPath.trim() || null,
            remoteHost: sshRemoteHost.trim() || null,
            remotePort: sshRemotePort ? Number(sshRemotePort) : null,
            hostKeyFingerprint: sshFingerprint.trim() || null,
          }
        : null,
      sshPassword: sshPassword.length > 0 ? sshPassword : null,
      sshKeyPassphrase: sshPassphrase.length > 0 ? sshPassphrase : null,
    }),
    [
      effectiveDialect,
      form,
      mode,
      profile?.id,
      sshAuth,
      sshEnabled,
      sshFingerprint,
      sshHost,
      sshKeyPath,
      sshPassphrase,
      sshPassword,
      sshPort,
      sshRemoteHost,
      sshRemotePort,
      sshUsername,
      uriText,
      uriValue,
    ],
  );

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
    setTestResult(null);
    setTestError(null);
    if (key === "name" || key === "host" || key === "port" || key === "password") {
      setFieldErrors((current) => {
        if (!current[key]) return current;
        const next = { ...current };
        delete next[key];
        return next;
      });
    }
  };

  const changeUri = (value: string) => {
    setUriText(value);
    setTestResult(null);
    setTestError(null);
    setFieldErrors((current) => {
      if (!current.connectionString) return current;
      const next = { ...current };
      delete next.connectionString;
      return next;
    });
    const next = parseConnectionString(value);
    if (next.value && !form.name.trim()) {
      setForm((current) =>
        current.name.trim()
          ? current
          : { ...current, name: next.value?.database || next.value?.host || "" },
      );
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

  const switchMode = (next: EntryMode) => {
    if (next === mode) return;
    if (next === "fields" && uriValue?.srv) {
      notify("SRV connections stay in connection-string mode.", "info");
      return;
    }
    if (next === "fields" && uriValue) {
      setForm((current) => ({
        ...current,
        dialect: uriValue.dialect,
        host: uriValue.host,
        port: String(uriValue.port),
        username: uriValue.username,
        database: uriValue.database ?? "",
        ssl: uriValue.ssl ?? current.ssl,
      }));
      setPortTouched(true);
    }
    if (next === "uri" && !uriText && profile?.connectionString) {
      setUriText(profile.connectionString);
    }
    setMode(next);
    setTestResult(null);
    setTestError(null);
    setFieldErrors({});
  };

  const validate = (requireTrust = true): boolean => {
    const errors: Record<string, string> = {};
    if (!form.name.trim()) errors.name = "Give this connection a name.";
    if (mode === "uri") {
      if (!uriText.trim()) {
        errors.connectionString = "Paste a connection string.";
      } else if (parsed.error) {
        errors.connectionString = parsed.error;
      }
      if (
        effectiveDialect === "mongodb" &&
        Boolean(uriValue?.username) &&
        !uriValue?.hasPassword &&
        form.password.length === 0 &&
        !profile?.id
      ) {
        errors.password = "Enter the password for this MongoDB user.";
      }
    } else {
      if (!form.host.trim()) errors.host = "Host is required.";
      const port = Number(form.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        errors.port = "Port must be 1–65535.";
      }
    }
    const files = sslFilesInput(form);
    if (files) {
      const sslMode = mode === "uri" ? (uriValue?.ssl ?? form.ssl) : form.ssl;
      if (effectiveDialect === "mongodb") {
        errors.sslFiles = "TLS certificate files are not supported for MongoDB.";
      } else if (sslMode === "disable") {
        errors.sslFiles =
          "SSL is disabled; clear the certificate files or choose a TLS mode.";
      } else if (Boolean(files.clientCertPath) !== Boolean(files.clientKeyPath)) {
        errors.sslFiles = "A client certificate and its key must be supplied together.";
      }
    }
    if (sshEnabled) {
      if (!sshHost.trim()) errors.sshHost = "SSH jump host is required.";
      const sshPortNumber = Number(sshPort);
      if (!Number.isInteger(sshPortNumber) || sshPortNumber < 1 || sshPortNumber > 65535) {
        errors.sshPort = "SSH port must be 1–65535.";
      }
      if (!sshUsername.trim()) errors.sshUsername = "SSH username is required.";
      if (sshAuth === "key" && !sshKeyPath.trim()) {
        errors.sshKeyPath = "Choose a private key file.";
      }
      if (srv) {
        errors.ssh = "SSH tunneling is not supported with mongodb+srv:// connections.";
      }
      if (requireTrust && !sshFingerprint.trim()) {
        errors.sshFingerprint = "Probe and trust the SSH host key first.";
      }
    }
    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const chooseKey = async () => {
    try {
      const selected = await open({ multiple: false, directory: false });
      if (typeof selected === "string") {
        setSshKeyPath(selected);
        setProbeResult(null);
        setProbeError(null);
      }
    } catch (error) {
      notify("Could not open the file picker.", "error", String(error));
    }
  };

  const chooseSslFile = async (
    key: "sslCaPath" | "sslClientCertPath" | "sslClientKeyPath",
  ) => {
    try {
      const selected = await open({ multiple: false, directory: false });
      if (typeof selected === "string") {
        set(key, selected);
        setFieldErrors((current) => {
          if (!current.sslFiles) return current;
          const next = { ...current };
          delete next.sslFiles;
          return next;
        });
      }
    } catch (error) {
      notify("Could not open the file picker.", "error", String(error));
    }
  };

  const runProbe = async () => {
    if (!validate(false)) return;
    setProbing(true);
    setProbeError(null);
    setProbeResult(null);
    try {
      const info = await probeSshHostKey(input);
      setProbeResult(info);
      setSshFingerprint(info.fingerprint);
    } catch (error) {
      setProbeError(errorText(error));
    } finally {
      setProbing(false);
    }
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

  const preview = uriValue ? (
    <div className="uri-preview" role="status">
      <div className="uri-preview-head">
        <span className="type-badge">{DIALECTS[uriValue.dialect].label}</span>
        {uriValue.srv ? <span className="mini-badge">SRV</span> : null}
        <span className="uri-preview-host mono">
          {uriValue.host}
          {uriValue.srv ? "" : `:${uriValue.port}`}
        </span>
        {uriValue.hasPassword ? (
          <span className="mini-badge">password included</span>
        ) : null}
      </div>
      <span className="uri-preview-detail">
        {uriValue.username || "no username"}
        {uriValue.database ? ` · ${uriValue.database}` : ""}
        {uriValue.ssl ? ` · SSL ${uriValue.ssl}` : ""}
        {uriValue.srv ? " · TLS resolved from DNS" : ""}
      </span>
    </div>
  ) : null;

  return (
    <Dialog
      title={profile ? "Edit connection" : "New connection"}
      subtitle={
        profile
          ? "Leave the password empty to keep the saved one."
          : "Passwords go to the OS keychain, never to the profile file."
      }
      onClose={onClose}
      width={620}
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
      <div className="connection-mode" role="tablist" aria-label="Connection input mode">
        <button
          type="button"
          role="tab"
          aria-selected={mode === "fields"}
          className={`connection-mode-button ${mode === "fields" ? "connection-mode-active" : ""}`}
          onClick={() => switchMode("fields")}
        >
          Fields
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "uri"}
          className={`connection-mode-button ${mode === "uri" ? "connection-mode-active" : ""}`}
          onClick={() => switchMode("uri")}
        >
          <Link2 size={12} />
          Connection string
        </button>
      </div>

      <div className="form-grid">
        <label className="field field-span-2">
          <span className="field-label">Name</span>
          <input
            className="input"
            value={form.name}
            onChange={(event) => set("name", event.target.value)}
            placeholder="Local MySQL"
            data-autofocus={mode === "fields" ? true : undefined}
            aria-invalid={Boolean(fieldErrors.name)}
          />
          {fieldErrors.name ? <span className="field-error">{fieldErrors.name}</span> : null}
        </label>

        {mode === "fields" ? (
          <>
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
                <option value="verify-ca">Verify CA</option>
                <option value="verify-full">Verify CA + host name</option>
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
                Default database
              </span>
              <input
                className="input"
                value={form.database}
                onChange={(event) => set("database", event.target.value)}
                placeholder={meta.mongo ? "test" : "optional"}
                spellCheck={false}
              />
            </label>
          </>
        ) : (
          <>
            <label className="field field-span-2">
              <span className="field-label">
                Connection string
                {srv ? <span className="mini-badge">MongoDB SRV</span> : null}
              </span>
              <textarea
                className="input mono connection-string-input"
                value={uriText}
                onChange={(event) => changeUri(event.target.value)}
                placeholder={
                  "mysql://user:password@127.0.0.1:3306/keizdb\n" +
                  "postgresql://user:password@host:5432/db?sslmode=require\n" +
                  "mongodb+srv://user:password@cluster.example.net/db"
                }
                spellCheck={false}
                autoComplete="off"
                rows={3}
                data-autofocus={mode === "uri" ? true : undefined}
                aria-invalid={Boolean(fieldErrors.connectionString || uriError)}
              />
              {fieldErrors.connectionString || uriError ? (
                <span className="field-error">{fieldErrors.connectionString || uriError}</span>
              ) : (
                <span className="field-hint">
                  Supported: mysql, mariadb, postgres/postgresql, mongodb, mongodb+srv.
                  The password is moved to the keychain; query parameters are kept.
                </span>
              )}
            </label>

            {preview}

            <label className="field field-span-2">
              <span className="field-label">
                Password <span className="field-hint">if not in the URI</span>
              </span>
              <input
                className="input"
                type="password"
                value={form.password}
                onChange={(event) => set("password", event.target.value)}
                placeholder={
                  uriValue?.hasPassword
                    ? "Taken from the connection string"
                    : profile
                      ? "Unchanged"
                      : "optional"
                }
                autoComplete="new-password"
                aria-invalid={Boolean(fieldErrors.password)}
              />
              {fieldErrors.password ? (
                <span className="field-error">{fieldErrors.password}</span>
              ) : null}
              <span className="field-hint">
                {uriValue?.hasPassword
                  ? "The password in the URI wins; it is stored in the OS keychain, not in the profile."
                  : "Blank keeps a saved password. An explicit password is used only when the URI has none. Atlas URIs usually omit it; enter it here if the saved secret cannot be read."}
              </span>
            </label>
          </>
        )}

        {effectiveDialect !== "mongodb" ? (
          mode === "fields" ? (
            <>
              <div className="field field-span-2">
                <span className="field-label">
                  TLS certificates{" "}
                  <span className="field-hint">
                    optional · paths only, no passphrase is stored
                  </span>
                </span>
                {fieldErrors.sslFiles ? (
                  <span className="field-error">{fieldErrors.sslFiles}</span>
                ) : (
                  <span className="field-hint">
                    Used by verify-ca and verify-full. Behind an SSH tunnel the TLS
                    peer is 127.0.0.1, so prefer verify-ca there.
                  </span>
                )}
              </div>
              <SslFileRow
                label="CA certificate"
                hint="PEM CA used for verification"
                value={form.sslCaPath}
                onChange={(value) => set("sslCaPath", value)}
                onBrowse={() => void chooseSslFile("sslCaPath")}
                onClear={() => set("sslCaPath", "")}
              />
              <SslFileRow
                label="Client certificate"
                hint="PEM; pair it with the key"
                value={form.sslClientCertPath}
                onChange={(value) => set("sslClientCertPath", value)}
                onBrowse={() => void chooseSslFile("sslClientCertPath")}
                onClear={() => set("sslClientCertPath", "")}
              />
              <SslFileRow
                label="Client key"
                hint="unencrypted PEM private key"
                value={form.sslClientKeyPath}
                onChange={(value) => set("sslClientKeyPath", value)}
                onBrowse={() => void chooseSslFile("sslClientKeyPath")}
                onClear={() => set("sslClientKeyPath", "")}
              />
            </>
          ) : (
            <span className="field-hint field-span-2">
              Certificate paths come from the URI (sslrootcert, sslca, sslcert,
              sslkey).
            </span>
          )
        ) : null}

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
            checked={sshEnabled}
            onChange={(event) => {
              setSshEnabled(event.target.checked);
              setProbeResult(null);
              setProbeError(null);
            }}
          />
          <span>
            <strong>SSH tunnel</strong>
            <span className="field-hint">
              Reach the database through a jump host. The SSH secret is stored in the OS
              keychain, separately from the database password.
            </span>
          </span>
        </label>

        {sshEnabled ? (
          <>
            <div className="field-row field-span-2">
              <label className="field">
                <span className="field-label">SSH host</span>
                <input
                  className="input"
                  value={sshHost}
                  onChange={(event) => {
                    setSshHost(event.target.value);
                    setProbeResult(null);
                    setSshFingerprint("");
                  }}
                  spellCheck={false}
                  aria-invalid={Boolean(fieldErrors.sshHost)}
                />
                {fieldErrors.sshHost ? (
                  <span className="field-error">{fieldErrors.sshHost}</span>
                ) : null}
              </label>
              <label className="field">
                <span className="field-label">SSH port</span>
                <input
                  className="input"
                  value={sshPort}
                  inputMode="numeric"
                  onChange={(event) => {
                    setSshPort(event.target.value.replace(/[^\d]/g, ""));
                    setProbeResult(null);
                    setSshFingerprint("");
                  }}
                  aria-invalid={Boolean(fieldErrors.sshPort)}
                />
                {fieldErrors.sshPort ? (
                  <span className="field-error">{fieldErrors.sshPort}</span>
                ) : null}
              </label>
            </div>

            <div className="field-row field-span-2">
              <label className="field">
                <span className="field-label">SSH username</span>
                <input
                  className="input"
                  value={sshUsername}
                  onChange={(event) => setSshUsername(event.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={Boolean(fieldErrors.sshUsername)}
                />
                {fieldErrors.sshUsername ? (
                  <span className="field-error">{fieldErrors.sshUsername}</span>
                ) : null}
              </label>
              <label className="field">
                <span className="field-label">SSH auth</span>
                <select
                  className="input"
                  value={sshAuth}
                  onChange={(event) => {
                    setSshAuth(event.target.value as SshAuth);
                    setProbeResult(null);
                  }}
                >
                  <option value="password">Password</option>
                  <option value="key">Private key</option>
                </select>
              </label>
            </div>

            {sshAuth === "password" ? (
              <label className="field field-span-2">
                <span className="field-label">
                  SSH password <span className="field-hint">stored in the keychain</span>
                </span>
                <input
                  className="input"
                  type="password"
                  value={sshPassword}
                  onChange={(event) => setSshPassword(event.target.value)}
                  placeholder={profile?.ssh?.auth === "password" ? "Unchanged" : ""}
                  autoComplete="new-password"
                />
              </label>
            ) : (
              <>
                <label className="field field-span-2">
                  <span className="field-label">Private key file</span>
                  <div className="builder-row">
                    <input
                      className="input mono"
                      value={sshKeyPath}
                      onChange={(event) => {
                        setSshKeyPath(event.target.value);
                        setProbeResult(null);
                      }}
                      placeholder="/Users/me/.ssh/id_ed25519"
                      spellCheck={false}
                      aria-invalid={Boolean(fieldErrors.sshKeyPath)}
                    />
                    <button type="button" className="btn btn-sm" onClick={() => void chooseKey()}>
                      Browse…
                    </button>
                  </div>
                  {fieldErrors.sshKeyPath ? (
                    <span className="field-error">{fieldErrors.sshKeyPath}</span>
                  ) : null}
                </label>
                <label className="field field-span-2">
                  <span className="field-label">
                    Key passphrase <span className="field-hint">optional, keychain</span>
                  </span>
                  <input
                    className="input"
                    type="password"
                    value={sshPassphrase}
                    onChange={(event) => setSshPassphrase(event.target.value)}
                    placeholder={profile?.ssh?.auth === "key" ? "Unchanged" : "optional"}
                    autoComplete="new-password"
                  />
                </label>
              </>
            )}

            <div className="field-row field-span-2">
              <label className="field">
                <span className="field-label">
                  Remote host <span className="field-hint">default: database host</span>
                </span>
                <input
                  className="input mono"
                  value={sshRemoteHost}
                  onChange={(event) => setSshRemoteHost(event.target.value)}
                  placeholder={form.host || "127.0.0.1"}
                  spellCheck={false}
                />
              </label>
              <label className="field">
                <span className="field-label">
                  Remote port <span className="field-hint">default: database port</span>
                </span>
                <input
                  className="input"
                  value={sshRemotePort}
                  inputMode="numeric"
                  onChange={(event) =>
                    setSshRemotePort(event.target.value.replace(/[^\d]/g, ""))
                  }
                  placeholder={form.port}
                />
              </label>
            </div>

            <div className="field field-span-2">
              <span className="field-label">Host key</span>
              <div className="builder-row">
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => void runProbe()}
                  disabled={probing}
                >
                  {probing ? <LoaderCircle size={12} className="spin" /> : null}
                  {probing ? "Probing…" : "Probe host key"}
                </button>
                <span className="field-hint">
                  {sshFingerprint
                    ? `Pinned: ${sshFingerprint}`
                    : "Probe and confirm the server key before saving."}
                </span>
              </div>
              {fieldErrors.ssh || fieldErrors.sshFingerprint ? (
                <span className="field-error">
                  {fieldErrors.ssh || fieldErrors.sshFingerprint}
                </span>
              ) : null}
              {probeResult ? (
                <div className="test-result test-ok" role="status">
                  <CircleCheck size={14} />
                  <div>
                    <span className="test-title">{probeResult.algorithm} host key</span>
                    <span className="test-detail mono">{probeResult.fingerprint}</span>
                  </div>
                </div>
              ) : null}
              {probeError ? (
                <div className="test-result test-error" role="alert">
                  <CircleExclamationPoint size={14} />
                  <span className="test-title">{probeError}</span>
                </div>
              ) : null}
            </div>
          </>
        ) : null}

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
              {testResult.serverVersion} · {testResult.databases.length} database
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
