import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  EXECUTION_STATUSES,
  type ExecutionDTO,
  type ExecutionStatus,
  type ListResponse,
  type PipelineDTO,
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
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  Label,
  PageHeader,
  Select,
  Spinner,
  Table,
  Td,
  Th,
} from "../components/ui";

const PAGE_SIZE = 25;

/**
 * Run history for one pipeline (Phase 2 Task 4 — execution dashboard).
 * Triggers only publish against the live (published) definition.
 */
export function PipelineRuns() {
  const { pipelineId } = useParams<{ pipelineId: string }>();
  const navigate = useNavigate();
  const { hasPermission } = useAuth();
  const canWrite = hasPermission("pipeline:write");

  const [pipeline, setPipeline] = useState<PipelineDTO | null>(null);
  const [data, setData] = useState<ListResponse<ExecutionDTO> | null>(null);
  const [status, setStatus] = useState<"" | ExecutionStatus>("");
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [showTrigger, setShowTrigger] = useState(false);
  const [ref, setRef] = useState("");
  const [commitSha, setCommitSha] = useState("");
  const [triggering, setTriggering] = useState(false);

  useEffect(() => {
    if (!pipelineId) return;
    apiFetch<PipelineDTO>(`/pipelines/${pipelineId}`)
      .then(setPipeline)
      .catch((err) => setError(errorMessage(err)));
  }, [pipelineId]);

  const load = useCallback(async () => {
    if (!pipelineId) return;
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
      if (status) params.set("status", status);
      setData(await apiFetch<ListResponse<ExecutionDTO>>(`/pipelines/${pipelineId}/executions?${params}`));
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [pipelineId, status, page]);

  useEffect(() => {
    void load();
  }, [load]);

  const totalPages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;
  const published = pipeline?.status === "PUBLISHED";

  const trigger = async (event: FormEvent) => {
    event.preventDefault();
    if (!pipelineId) return;
    setTriggering(true);
    setNotice(null);
    try {
      const execution = await apiFetch<ExecutionDTO>(`/pipelines/${pipelineId}/executions`, {
        method: "POST",
        body: JSON.stringify({
          ref: ref.trim() || undefined,
          commitSha: commitSha.trim() || undefined,
        }),
      });
      setShowTrigger(false);
      setRef("");
      setCommitSha("");
      setNotice({
        kind: "success",
        text: `Run started. Stages dispatch on your external CI providers — sync as they progress.`,
      });
      navigate(`/executions/${execution.id}`);
    } catch (err) {
      setNotice({ kind: "error", text: errorMessage(err) });
    } finally {
      setTriggering(false);
    }
  };

  return (
    <div>
      <PageHeader
        title={pipeline ? `${pipeline.name} — runs` : "Pipeline runs"}
        description="Each run maps to real executions on your external CI providers. Nothing executes inside this application."
        actions={
          <div className="flex items-center gap-2">
            <Button variant="secondary" onClick={() => void load()}>
              Refresh
            </Button>
            {canWrite && (
              <Button disabled={!published} onClick={() => setShowTrigger((v) => !v)}>
                {showTrigger ? "Cancel" : "Trigger run"}
              </Button>
            )}
          </div>
        }
      />

      <div className="mb-4 flex items-center gap-2">
        <Link to={`/pipelines/${pipelineId}`} className="text-sm font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400">
          ← Pipeline
        </Link>
        <Link to="/pipelines" className="text-sm text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200">
          All pipelines
        </Link>
      </div>

      {pipeline && pipeline.status !== "PUBLISHED" && (
        <Alert kind="info">
          {pipeline.status === "DRAFT"
            ? "This pipeline is still a draft — publish it before runs can be triggered."
            : "This pipeline is archived — new runs cannot be triggered."}
        </Alert>
      )}

      {error && <Alert kind="error">{error}</Alert>}
      {notice && <Alert kind={notice.kind}>{notice.text}</Alert>}

      {showTrigger && published && (
        <Card className="mb-6 p-5">
          <form onSubmit={trigger} className="grid gap-4 sm:grid-cols-2">
            <div>
              <Label>Branch or tag (ref)</Label>
              <Input
                value={ref}
                onChange={(e) => setRef(e.target.value)}
                placeholder="e.g. main (defaults to the provider default branch)"
              />
            </div>
            <div>
              <Label>Commit SHA (optional)</Label>
              <Input
                value={commitSha}
                onChange={(e) => setCommitSha(e.target.value)}
                placeholder="e.g. 9c4f0d2…"
                minLength={7}
              />
            </div>
            <div className="flex items-end sm:col-span-2">
              <Button type="submit" disabled={triggering}>
                {triggering ? "Dispatching…" : "Start run"}
              </Button>
            </div>
            <p className="text-xs text-slate-400 dark:text-slate-500 sm:col-span-2">
              Stages with a repository and workflow configured dispatch to your CI provider. This
              runs the published version (v{pipeline.version}).
            </p>
          </form>
        </Card>
      )}

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Select
          className="max-w-48"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as "" | ExecutionStatus);
            setPage(1);
          }}
        >
          <option value="">All statuses</option>
          {EXECUTION_STATUSES.map((s) => (
            <option key={s} value={s}>
              {EXECUTION_STATUS_LABELS[s]}
            </option>
          ))}
        </Select>
      </div>

      <Card>
        {!data ? (
          <Spinner />
        ) : data.items.length === 0 ? (
          <EmptyState
            title="No runs yet"
            hint={
              published
                ? "Trigger a run, or runs started from SCM webhooks will appear here."
                : "Publish this pipeline to start its first run."
            }
          />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Status</Th>
                <Th>Trigger</Th>
                <Th>Ref</Th>
                <Th>Commit</Th>
                <Th>Stages</Th>
                <Th>Started</Th>
                <Th />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {data.items.map((execution) => {
                const totalStages = execution.stageDetails.length;
                const doneStages = execution.stageDetails.filter((d) =>
                  isTerminalExecution(d.status),
                ).length;
                return (
                  <tr key={execution.id}>
                    <Td>
                      <Badge tone={EXECUTION_STATUS_TONES[execution.status]}>
                        {EXECUTION_STATUS_LABELS[execution.status]}
                      </Badge>
                    </Td>
                    <Td className="text-sm">{EXECUTION_TRIGGER_LABELS[execution.trigger]}</Td>
                    <Td>
                      <span className="font-mono text-xs">{execution.branch ?? execution.externalRef?.repo ?? "—"}</span>
                    </Td>
                    <Td>
                      <span className="font-mono text-xs">{execution.commitSha ?? "—"}</span>
                    </Td>
                    <Td className="text-sm">
                      {totalStages > 0 ? `${doneStages}/${totalStages}` : "—"}
                    </Td>
                    <Td className="whitespace-nowrap">{formatDate(execution.startedAt ?? execution.createdAt)}</Td>
                    <Td className="whitespace-nowrap text-right">
                      <Link to={`/executions/${execution.id}`}>
                        <Button variant="ghost">Open</Button>
                      </Link>
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
      </Card>

      {data && data.total > PAGE_SIZE && (
        <div className="mt-4 flex items-center justify-between text-sm text-slate-500 dark:text-slate-400">
          <span>
            Page {data.page} of {totalPages} · {data.total} total
          </span>
          <div className="flex gap-2">
            <Button variant="secondary" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
              Previous
            </Button>
            <Button
              variant="secondary"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
