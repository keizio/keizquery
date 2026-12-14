import { useEffect, useState } from "react";
import { KeyRound, LoaderCircle, Shield, Trash, UserPlus } from "lucide-react";
import {
  createDbUser,
  dropDbUser,
  grantPrivilege,
  listDbUsers,
  listGrants,
  revokePrivilege,
  toIpcError,
  type DbUser,
  type GrantEntry,
} from "../../lib/ipc";
import { useApp } from "../../state/app";
import { useToast } from "../ui/Toast";
import { Dialog } from "../ui/Dialog";
import { ConfirmDialog } from "../ui/ConfirmDialog";

const PRIVILEGES = [
  "SELECT",
  "INSERT",
  "UPDATE",
  "DELETE",
  "CREATE",
  "DROP",
  "ALTER",
  "INDEX",
  "REFERENCES",
  "ALL",
];

export function UsersDialog({
  connectionId,
  database,
  schema,
  onClose,
}: {
  connectionId: string;
  database: string;
  schema: string;
  onClose: () => void;
}) {
  const { profiles } = useApp();
  const { notify } = useToast();
  const profile = profiles.find((entry) => entry.id === connectionId);
  const postgres = profile?.dialect === "postgres";
  const [users, setUsers] = useState<DbUser[]>([]);
  const [selected, setSelected] = useState<DbUser | null>(null);
  const [grants, setGrants] = useState<GrantEntry[]>([]);
  const [name, setName] = useState("");
  const [host, setHost] = useState("%");
  const [password, setPassword] = useState("");
  const [canLogin, setCanLogin] = useState(true);
  const [superuser, setSuperuser] = useState(false);
  const [privilege, setPrivilege] = useState("SELECT");
  const [grantDatabase, setGrantDatabase] = useState(database);
  const [grantSchema, setGrantSchema] = useState(schema || "public");
  const [grantTable, setGrantTable] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<DbUser | null>(null);

  const reload = async () => {
    try {
      const next = await listDbUsers(connectionId);
      setUsers(next);
      if (selected) {
        const refreshed = next.find(
          (user) => user.name === selected.name && user.host === selected.host,
        );
        setSelected(refreshed ?? null);
      }
    } catch (caught) {
      setError(toIpcError(caught).message);
    }
  };

  useEffect(() => {
    void reload();
  }, [connectionId]);

  const loadGrants = async (user: DbUser) => {
    setSelected(user);
    try {
      setGrants(await listGrants({ connectionId, name: user.name, host: user.host }));
    } catch (caught) {
      setError(toIpcError(caught).message);
    }
  };

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      await createDbUser({
        connectionId,
        name: name.trim(),
        host: postgres ? null : host.trim(),
        password: password || null,
        canLogin,
        superuser,
      });
      setName("");
      setPassword("");
      setSuperuser(false);
      await reload();
      notify("User created.", "success");
    } catch (caught) {
      setError(toIpcError(caught).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (user: DbUser) => {
    setBusy(true);
    try {
      await dropDbUser({ connectionId, name: user.name, host: user.host });
      setDropTarget(null);
      if (selected?.name === user.name && selected.host === user.host) {
        setSelected(null);
        setGrants([]);
      }
      await reload();
      notify(`Dropped ${user.name}.`, "success");
    } catch (caught) {
      setError(toIpcError(caught).message);
      setDropTarget(null);
    } finally {
      setBusy(false);
    }
  };

  const changePrivilege = async (grant: boolean) => {
    if (!selected) return;
    setBusy(true);
    setError(null);
    try {
      const request = {
        connectionId,
        name: selected.name,
        host: selected.host,
        privilege,
        database: grantDatabase.trim(),
        schema: postgres ? grantSchema.trim() || "public" : null,
        table: grantTable.trim() || null,
      };
      if (grant) await grantPrivilege(request);
      else await revokePrivilege(request);
      await loadGrants(selected);
      notify(grant ? "Privilege granted." : "Privilege revoked.", "success");
    } catch (caught) {
      setError(toIpcError(caught).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Dialog
        title="Users & roles"
        subtitle={profile?.name ?? connectionId}
        width={920}
        busy={busy}
        onClose={onClose}
        footer={
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Close
          </button>
        }
      >
        <div className="users-layout">
          <div className="users-list">
            {users.length === 0 ? (
              <p className="muted-note">No users visible to this account.</p>
            ) : (
              users.map((user) => (
                <div
                  key={`${user.name}@${user.host ?? ""}`}
                  className={`user-row ${selected?.name === user.name && selected?.host === user.host ? "user-row-active" : ""}`}
                >
                  <button type="button" className="user-main" onClick={() => void loadGrants(user)}>
                    <span className="user-name">
                      <Shield size={12} /> {user.name}
                      {user.host ? <span className="field-hint">@{user.host}</span> : null}
                    </span>
                    <span className="field-hint">
                      {user.superuser ? "superuser · " : ""}
                      {user.canLogin ? "login" : "no login"}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="icon-button icon-button-xs"
                    aria-label={`Drop ${user.name}`}
                    onClick={() => setDropTarget(user)}
                    disabled={busy}
                  >
                    <Trash size={11} />
                  </button>
                </div>
              ))
            )}

            <div className="user-create">
              <h3 className="section-title">
                <UserPlus size={12} /> New user
              </h3>
              <div className="field-row">
                <label className="field">
                  <span className="field-label">Name</span>
                  <input className="input" value={name} onChange={(event) => setName(event.target.value)} />
                </label>
                {!postgres ? (
                  <label className="field">
                    <span className="field-label">Host</span>
                    <input className="input" value={host} onChange={(event) => setHost(event.target.value)} />
                  </label>
                ) : null}
              </div>
              <label className="field">
                <span className="field-label">Password</span>
                <input
                  className="input"
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  autoComplete="new-password"
                />
              </label>
              <label className="checkbox-field checkbox-inline">
                <input type="checkbox" checked={canLogin} onChange={(event) => setCanLogin(event.target.checked)} />
                <span>Can log in</span>
              </label>
              <label className="checkbox-field checkbox-inline">
                <input
                  type="checkbox"
                  checked={superuser}
                  onChange={(event) => setSuperuser(event.target.checked)}
                />
                <span>Superuser</span>
              </label>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => void create()}
                disabled={busy || !name.trim()}
              >
                {busy ? <LoaderCircle size={12} className="spin" /> : <UserPlus size={12} />}
                Create user
              </button>
            </div>
          </div>

          <div className="user-grants">
            <h3 className="section-title">
              <KeyRound size={12} /> {selected ? `Grants for ${selected.name}` : "Grants"}
            </h3>
            {!selected ? (
              <p className="muted-note">Select a user to see grants.</p>
            ) : (
              <>
                <div className="grants-list">
                  {grants.length === 0 ? (
                    <p className="muted-note">No grants returned.</p>
                  ) : (
                    grants.map((entry, index) => (
                      <pre key={index} className="grant-line">
                        {entry.text}
                      </pre>
                    ))
                  )}
                </div>
                <div className="grant-form">
                  <div className="field-row">
                    <label className="field">
                      <span className="field-label">Privilege</span>
                      <select
                        className="input"
                        value={privilege}
                        onChange={(event) => setPrivilege(event.target.value)}
                      >
                        {PRIVILEGES.map((value) => (
                          <option key={value} value={value}>
                            {value}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field">
                      <span className="field-label">Database</span>
                      <input
                        className="input mono"
                        value={grantDatabase}
                        onChange={(event) => setGrantDatabase(event.target.value)}
                      />
                    </label>
                    {postgres ? (
                      <label className="field">
                        <span className="field-label">Schema</span>
                        <input
                          className="input mono"
                          value={grantSchema}
                          onChange={(event) => setGrantSchema(event.target.value)}
                          placeholder="public"
                        />
                      </label>
                    ) : null}
                    <label className="field">
                      <span className="field-label">Table (optional)</span>
                      <input
                        className="input mono"
                        value={grantTable}
                        onChange={(event) => setGrantTable(event.target.value)}
                      />
                    </label>
                  </div>
                  <div className="builder-actions">
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => void changePrivilege(true)}
                      disabled={busy || !grantDatabase.trim()}
                    >
                      Grant
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-danger-ghost"
                      onClick={() => void changePrivilege(false)}
                      disabled={busy || !grantDatabase.trim()}
                    >
                      Revoke
                    </button>
                  </div>
                </div>
              </>
            )}
            {error ? (
              <div className="field-error" role="alert">
                {error}
              </div>
            ) : null}
          </div>
        </div>
      </Dialog>

      {dropTarget ? (
        <ConfirmDialog
          title={`Drop user “${dropTarget.name}”${dropTarget.host ? `@${dropTarget.host}` : ""}?`}
          tone="danger"
          confirmLabel="Drop user"
          busy={busy}
          message="The account is removed. Objects it owns are not deleted."
          onConfirm={() => void remove(dropTarget)}
          onClose={() => setDropTarget(null)}
        />
      ) : null}
    </>
  );
}
