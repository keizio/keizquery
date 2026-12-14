import { useEffect, useState } from "react";
import { CalendarClock, LoaderCircle, Play, Trash } from "lucide-react";
import {
  deleteJob,
  listJobRuns,
  listJobs,
  runJobNow,
  saveJob,
  toIpcError,
  type JobRun,
  type ScheduledJob,
} from "../../lib/ipc";
import { useApp } from "../../state/app";
import { useToast } from "../ui/Toast";
import { Dialog } from "../ui/Dialog";
import { formatTime } from "../../lib/format";

const EMPTY: ScheduledJob = {
  id: "",
  name: "",
  connectionId: "",
  database: "",
  schema: "",
  sql: "",
  intervalMinutes: 60,
  enabled: true,
  createdAt: "",
  lastRunAt: null,
  lastStatus: null,
  lastError: null,
};

export function JobsDialog({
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
  const [jobs, setJobs] = useState<ScheduledJob[]>([]);
  const [runs, setRuns] = useState<JobRun[]>([]);
  const [draft, setDraft] = useState<ScheduledJob>({
    ...EMPTY,
    connectionId,
    database,
    schema,
    name: "Scheduled query",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = async () => {
    try {
      const [nextJobs, nextRuns] = await Promise.all([listJobs(), listJobRuns()]);
      setJobs(nextJobs);
      setRuns(nextRuns);
    } catch (caught) {
      setError(toIpcError(caught).message);
    }
  };

  useEffect(() => {
    void reload();
  }, []);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const saved = await saveJob(draft);
      setDraft({ ...saved });
      await reload();
      notify(`Saved job “${saved.name}”.`, "success");
    } catch (caught) {
      setError(toIpcError(caught).message);
    } finally {
      setBusy(false);
    }
  };

  const runNow = async (job: ScheduledJob) => {
    setBusy(true);
    setError(null);
    try {
      const run = await runJobNow(job.id);
      await reload();
      notify(
        run.ok ? `Ran “${job.name}”.` : `“${job.name}” failed.`,
        run.ok ? "success" : "error",
        run.error ?? undefined,
      );
    } catch (caught) {
      setError(toIpcError(caught).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (job: ScheduledJob) => {
    setBusy(true);
    try {
      await deleteJob(job.id);
      if (draft.id === job.id) {
        setDraft({ ...EMPTY, connectionId, database, schema, name: "Scheduled query" });
      }
      await reload();
      notify(`Deleted “${job.name}”.`, "success");
    } catch (caught) {
      setError(toIpcError(caught).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title="Scheduled jobs"
      subtitle="Runs while the app is open. Times are local."
      width={920}
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Close
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void save()}
            disabled={busy || !draft.name.trim() || !draft.sql.trim()}
          >
            {busy ? <LoaderCircle size={13} className="spin" /> : null}
            {draft.id ? "Save job" : "Create job"}
          </button>
        </>
      }
    >
      <div className="jobs-layout">
        <div className="jobs-list">
          {jobs.length === 0 ? (
            <p className="muted-note">No scheduled jobs yet.</p>
          ) : (
            jobs.map((job) => (
              <div key={job.id} className="job-row">
                <button
                  type="button"
                  className="job-main"
                  onClick={() => setDraft(job)}
                >
                  <span className="job-name">
                    <CalendarClock size={12} /> {job.name}
                  </span>
                  <span className="field-hint">
                    {job.database}
                    {job.schema && job.schema !== job.database ? `.${job.schema}` : ""} • every {job.intervalMinutes} min · {job.enabled ? "enabled" : "paused"}
                    {job.lastRunAt ? ` · ran ${formatTime(job.lastRunAt)}` : ""}
                  </span>
                </button>
                <button
                  type="button"
                  className="icon-button icon-button-xs"
                  aria-label={`Run ${job.name} now`}
                  onClick={() => void runNow(job)}
                  disabled={busy}
                >
                  <Play size={11} />
                </button>
                <button
                  type="button"
                  className="icon-button icon-button-xs"
                  aria-label={`Delete ${job.name}`}
                  onClick={() => void remove(job)}
                  disabled={busy}
                >
                  <Trash size={11} />
                </button>
              </div>
            ))
          )}
        </div>

        <div className="jobs-form">
          <div className="field-row">
            <label className="field">
              <span className="field-label">Name</span>
              <input
                className="input"
                value={draft.name}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              />
            </label>
            <label className="field">
              <span className="field-label">Every (minutes)</span>
              <input
                className="input"
                value={draft.intervalMinutes}
                inputMode="numeric"
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    intervalMinutes: Number(event.target.value.replace(/[^\d]/g, "")) || 0,
                  })
                }
              />
            </label>
          </div>
          <div className="field-row">
            <label className="field">
              <span className="field-label">Connection</span>
              <select
                className="input"
                value={draft.connectionId}
                onChange={(event) => setDraft({ ...draft, connectionId: event.target.value })}
              >
                {profiles
                  .filter((profile) => profile.dialect !== "mongodb")
                  .map((profile) => (
                    <option key={profile.id} value={profile.id}>
                      {profile.name}
                    </option>
                  ))}
              </select>
            </label>
            <label className="field">
              <span className="field-label">Database</span>
              <input
                className="input mono"
                value={draft.database}
                onChange={(event) => setDraft({ ...draft, database: event.target.value })}
              />
            </label>
            <label className="field">
              <span className="field-label">Schema (PostgreSQL)</span>
              <input
                className="input mono"
                value={draft.schema}
                onChange={(event) => setDraft({ ...draft, schema: event.target.value })}
                placeholder="public"
              />
            </label>
          </div>
          <label className="field">
            <span className="field-label">SQL</span>
            <textarea
              className="input mono"
              rows={6}
              value={draft.sql}
              onChange={(event) => setDraft({ ...draft, sql: event.target.value })}
              spellCheck={false}
            />
          </label>
          <label className="checkbox-field checkbox-inline">
            <input
              type="checkbox"
              checked={draft.enabled}
              onChange={(event) => setDraft({ ...draft, enabled: event.target.checked })}
            />
            <span>Enabled</span>
          </label>
          {draft.lastRunAt ? (
            <div className="field-hint">
              Last run {formatTime(draft.lastRunAt)} · {draft.lastStatus ?? "unknown"}
              {draft.lastError ? ` · ${draft.lastError}` : ""}
            </div>
          ) : null}
          {error ? (
            <div className="field-error" role="alert">
              {error}
            </div>
          ) : null}
        </div>
      </div>

      <div className="jobs-runs">
        <h3 className="section-title">Recent runs</h3>
        {runs.length === 0 ? (
          <p className="muted-note">No runs yet.</p>
        ) : (
          <ul className="run-list">
            {runs.slice(0, 20).map((run, index) => (
              <li key={`${run.at}-${index}`} className={run.ok ? "run-ok" : "run-error"}>
                <span>{formatTime(run.at)}</span>
                <span>{run.jobName}</span>
                <span>{run.ok ? `${run.rows} row(s)` : run.error}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
}
