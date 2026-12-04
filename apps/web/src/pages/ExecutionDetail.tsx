import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import {
  PIPELINE_STAGE_LABELS,
  type ExecutionDTO,
  type StageExecutionDetailDTO,
} from "@premortem/shared";
import { apiFetch } from "../lib/api";
import { useAuth } from "../lib/auth";
import {
  EXECUTION_STATUS_LABELS,
  EXECUTION_STATUS_TONES,
  EXECUTION_TRIGGER_LABELS,
  isTerminalExecution,
} from "../lib/executions";
import { errorMessage, formatDate } from "../lib/format";
import { Alert, Badge, Button, Card, Spinner } from "../components/ui";

function formatDuration(start?: string, end?: string): string {
  if (!start) return "—";
  const startMs = new Date(start).getTime();
  const endMs = end ? new Date(end).getTime() : Date.now();
  const seconds = Math.max(0, Math.round((endMs - startMs) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${seconds % 60}s`;
}

function StageRow({ detail }: { detail: StageExecutionDetailDTO }) {
  const externalUrl = detail.externalRef?.url;
  const scanId = detail.externalRef?.scanId;
  return (
    <li className="flex flex-wrap items-start justify-between gap-3 py-3">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">{detail.name}</p>
          <Badge tone={EXECUTION_STATUS_TONES[detail.status]}>
            {EXECUTION_STATUS_LABELS[detail.status]}
          </Badge>
          {detail.attempts > 1 && (
            <Badge tone="warning">
              {detail.attempts} attempts
            </Badge>
          )}
        </div>
        <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
          {PIPELINE_STAGE_LABELS[detail.type]}
          {detail.provider ? ` · via ${detail.provider}` : ""}
        </p>
        {detail.error && (
          <p className="mt-1 max-w-xl whitespace-pre-wrap rounded bg-red-50 px-2 py-1 font-mono text-xs text-red-700 dark:bg-red-950 dark:text-red-300">
            {detail.error}
          </p>
        )}
        <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">
          {formatDate(detail.startedAt)}
          {detail.startedAt ? ` · ${formatDuration(detail.startedAt, detail.endedAt)}` : ""}
        </p>
      </div>
      {externalUrl && (
        <a
          href={externalUrl}
          target="_blank"
          rel="noreferrer"
          className="text-sm font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400"
        >
          Provider run ↗
        </a>
      )}
      {scanId && (
        <Link
          to={`/security/scans/${scanId}`}
          className="text-sm font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400"
        >
          Security scan ↗
        </Link>
      )}
    </li>
  );
}

/**
 * Single execution view (Phase 2 Task 4 — execution dashboard with authorized
 * deep links). Sync polls the provider for real status; cancel forwards to the
 * provider. Nothing about the run is invented locally.
 */
export function ExecutionDetail() {
  const { executionId } = useParams<{ executionId: string }>();
  const { hasPermission } = useAuth();
  const canWrite = hasPermission("pipeline:write");

  const [execution, setExecution] = useState<ExecutionDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!executionId) return;
    try {
      setExecution(await apiFetch<ExecutionDTO>(`/executions/${executionId}`));
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [executionId]);

  useEffect(() => {
    void load();
  }, [load]);

  // While the run is live, poll the provider-backed status.
  useEffect(() => {
    if (!execution || isTerminalExecution(execution.status)) return;
    const timer = setInterval(() => void load(), 10_000);
    return () => clearInterval(timer);
  }, [execution, load]);

  const act = async (action: "sync" | "cancel") => {
    if (!executionId) return;
    setBusy(true);
    setNotice(null);
    try {
      setExecution(
        await apiFetch<ExecutionDTO>(`/executions/${executionId}/${action}`, { method: "POST" }),
      );
      setNotice({
        kind: "success",
        text:
          action === "sync"
            ? "Synced with the provider."
            : "Cancellation forwarded to the provider run(s).",
      });
    } catch (err) {
      setNotice({ kind: "error", text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  if (error) {
    return (
      <div>
        <Alert kind="error">{error}</Alert>
        <Link to="/pipelines" className="text-sm font-medium text-indigo-600 dark:text-indigo-400">
          Back to pipelines
        </Link>
      </div>
    );
  }

  if (!execution) {
    return <Spinner />;
  }

  const terminal = isTerminalExecution(execution.status);
  const runsLink = `/pipelines/${execution.pipelineId}/runs`;

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link
            to={runsLink}
            className="text-sm font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400"
          >
            ← Runs
          </Link>
          <h1 className="text-2xl font-semibold text-slate-900 dark:text-slate-100">
            Run {execution.id.slice(-8)}
          </h1>
          <Badge tone={EXECUTION_STATUS_TONES[execution.status]}>
            {EXECUTION_STATUS_LABELS[execution.status]}
          </Badge>
          {execution.pipelineVersion > 0 && (
            <Badge tone="neutral">v{execution.pipelineVersion}</Badge>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canWrite && (
            <>
              <Button
                variant="secondary"
                disabled={busy || terminal}
                onClick={() => void act("sync")}
              >
                {busy ? "Working…" : "Sync"}
              </Button>
              <Button
                variant="danger"
                disabled={busy || terminal}
                onClick={() => void act("cancel")}
              >
                Cancel
              </Button>
            </>
          )}
        </div>
      </div>

      {notice && <Alert kind={notice.kind}>{notice.text}</Alert>}
      {execution.error && <Alert kind="error">{execution.error}</Alert>}

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="p-5 lg:col-span-1">
          <h2 className="mb-3 text-sm font-semibold text-slate-900 dark:text-slate-100">
            Details
          </h2>
          <dl className="space-y-2 text-sm">
            <div className="flex justify-between gap-3">
              <dt className="text-slate-500 dark:text-slate-400">Trigger</dt>
              <dd>{EXECUTION_TRIGGER_LABELS[execution.trigger]}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-slate-500 dark:text-slate-400">Branch / ref</dt>
              <dd className="font-mono text-xs">{execution.branch ?? "—"}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-slate-500 dark:text-slate-400">Commit</dt>
              <dd className="font-mono text-xs">{execution.commitSha ?? "—"}</dd>
            </div>
            {execution.environmentId && (
              <div className="flex justify-between gap-3">
                <dt className="text-slate-500 dark:text-slate-400">Environment</dt>
                <dd className="font-mono text-xs">{execution.environmentId}</dd>
              </div>
            )}
            <div className="flex justify-between gap-3">
              <dt className="text-slate-500 dark:text-slate-400">Started</dt>
              <dd>{formatDate(execution.startedAt ?? execution.createdAt)}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-slate-500 dark:text-slate-400">Duration</dt>
              <dd>{formatDuration(execution.startedAt, execution.endedAt)}</dd>
            </div>
            {execution.externalRef && (
              <div className="flex justify-between gap-3">
                <dt className="text-slate-500 dark:text-slate-400">Provider</dt>
                <dd>
                  {execution.externalRef.url ? (
                    <a
                      href={execution.externalRef.url}
                      target="_blank"
                      rel="noreferrer"
                      className="text-indigo-600 hover:text-indigo-500 dark:text-indigo-400"
                    >
                      {execution.externalRef.provider} ↗
                    </a>
                  ) : (
                    execution.externalRef.provider
                  )}
                </dd>
              </div>
            )}
          </dl>
          {!terminal && (
            <p className="mt-4 text-xs text-slate-400 dark:text-slate-500">
              Live runs refresh automatically every 10 seconds while the provider reports progress.
            </p>
          )}
        </Card>

        <Card className="p-5 lg:col-span-2">
          <h2 className="mb-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
            Stages
          </h2>
          {execution.stageDetails.length === 0 ? (
            <p className="py-4 text-sm text-slate-400 dark:text-slate-500">
              No stage records yet — the run is being prepared.
            </p>
          ) : (
            <ol className="divide-y divide-slate-200 dark:divide-slate-800">
              {execution.stageDetails.map((detail) => (
                <StageRow key={detail.stageId} detail={detail} />
              ))}
            </ol>
          )}
        </Card>
      </div>
    </div>
  );
}
