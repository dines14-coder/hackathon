import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  DeploymentStatusDTO,
  HEALTH_STATUSES,
  HealthStatus,
  ListResponse,
  MonitoringEventDTO,
  ServiceHealthDTO,
  WorkflowExecutionDTO,
} from "@premortem/shared";
import { apiFetch } from "../lib/api";
import { errorMessage, formatDate } from "../lib/format";
import {
  Alert,
  Badge,
  Card,
  EmptyState,
  Input,
  PageHeader,
  Select,
  Spinner,
  Table,
  Td,
  Th,
} from "../components/ui";

const PAGE_SIZE = 15;

type Tab = "health" | "history" | "workflows";

/**
 * Phase 6 Module 1 & 5 — application monitoring and read-only workflow
 * observability. All data is real (ingested samples, live service health,
 * existing pipeline executions); Phase 5 deployment events are not invented
 * and are reported as unavailable.
 */
export function Monitoring() {
  const [tab, setTab] = useState<Tab>("health");

  return (
    <div>
      <PageHeader
        title="Monitoring"
        description="Application availability, response times, error rates and workflow execution status."
      />
      <div className="mb-4 flex gap-2 border-b border-slate-200 dark:border-slate-800">
        {(
          [
            ["health", "Service health"],
            ["history", "Event history"],
            ["workflows", "Workflows"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`border-b-2 px-3 py-2 text-sm font-medium ${
              tab === key
                ? "border-indigo-600 text-indigo-700 dark:border-indigo-400 dark:text-indigo-300"
                : "border-transparent text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <DeploymentBanner />
      {tab === "health" && <HealthView />}
      {tab === "history" && <HistoryView />}
      {tab === "workflows" && <WorkflowsView />}
    </div>
  );
}

/** Honest Phase 5 integration status — deployment events do not exist yet. */
function DeploymentBanner() {
  const [status, setStatus] = useState<DeploymentStatusDTO | null>(null);
  useEffect(() => {
    let cancelled = false;
    apiFetch<DeploymentStatusDTO>("/monitoring/deployments/status")
      .then((result) => {
        if (!cancelled) setStatus(result);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);
  if (!status) return null;
  return (
    <div className="mb-4">
      <Alert kind="info">
        Deployment events: {status.reason}. Monitoring continues to use available Phase 2/6 data
        sources only.
      </Alert>
    </div>
  );
}

function healthTone(status: HealthStatus): "success" | "warning" | "danger" | "neutral" {
  switch (status) {
    case "UP":
      return "success";
    case "DEGRADED":
      return "warning";
    case "DOWN":
      return "danger";
    default:
      return "neutral";
  }
}

function HealthView() {
  const [items, setItems] = useState<ServiceHealthDTO[] | null>(null);
  const [projectId, setProjectId] = useState("");
  const [status, setStatus] = useState<"" | HealthStatus>("");
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (projectId) params.set("projectId", projectId);
      if (status) params.set("status", status);
      const result = await apiFetch<{ items: ServiceHealthDTO[] }>(
        `/monitoring/health?${params}`,
      );
      setItems(result.items);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [projectId, status]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div>
      {error && (
        <div className="mb-4">
          <Alert kind="error">{error}</Alert>
        </div>
      )}
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Input
          className="max-w-56"
          placeholder="Project id (optional)"
          value={projectId}
          onChange={(e) => setProjectId(e.target.value)}
        />
        <Select
          className="max-w-48"
          value={status}
          onChange={(e) => setStatus(e.target.value as "" | HealthStatus)}
        >
          <option value="">All statuses</option>
          {HEALTH_STATUSES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </Select>
      </div>
      <Card>
        {!items ? (
          <Spinner />
        ) : items.length === 0 ? (
          <EmptyState
            title="No monitoring data yet"
            hint="Ingest monitoring events through the API or a configured collector."
          />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Service</Th>
                <Th>Project</Th>
                <Th>Environment</Th>
                <Th>Status</Th>
                <Th>Availability</Th>
                <Th>Error rate</Th>
                <Th>p50 latency</Th>
                <Th>Last event</Th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {items.map((h) => (
                <tr key={h.id}>
                  <Td className="font-medium text-slate-900 dark:text-slate-100">{h.service}</Td>
                  <Td>{h.projectId}</Td>
                  <Td>{h.environmentId ?? "—"}</Td>
                  <Td>
                    <Badge tone={healthTone(h.status)}>{h.status}</Badge>
                  </Td>
                  <Td>
                    {h.availabilityPercent === undefined ? "—" : `${h.availabilityPercent.toFixed(2)}%`}
                  </Td>
                  <Td>{h.errorRate === undefined ? "—" : `${h.errorRate.toFixed(2)}%`}</Td>
                  <Td>{h.responseTimeP50Ms === undefined ? "—" : `${h.responseTimeP50Ms} ms`}</Td>
                  <Td className="whitespace-nowrap">{formatDate(h.lastEventAt)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </div>
  );
}

function HistoryView() {
  const [data, setData] = useState<ListResponse<MonitoringEventDTO> | null>(null);
  const [service, setService] = useState("");
  const [metric, setMetric] = useState("");
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
      if (service) params.set("service", service);
      if (metric) params.set("metric", metric);
      const result = await apiFetch<ListResponse<MonitoringEventDTO>>(
        `/monitoring/history?${params}`,
      );
      setData(result);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [page, service, metric]);

  useEffect(() => {
    void load();
  }, [load]);

  const totalPages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  return (
    <div>
      {error && (
        <div className="mb-4">
          <Alert kind="error">{error}</Alert>
        </div>
      )}
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Input
          className="max-w-56"
          placeholder="Service name"
          value={service}
          onChange={(e) => {
            setService(e.target.value);
            setPage(1);
          }}
        />
        <Select
          className="max-w-56"
          value={metric}
          onChange={(e) => {
            setMetric(e.target.value);
            setPage(1);
          }}
        >
          <option value="">All metrics</option>
          <option value="availability">availability</option>
          <option value="healthcheck">healthcheck</option>
          <option value="responseTimeMs">responseTimeMs</option>
          <option value="errorCount">errorCount</option>
          <option value="errorRate">errorRate</option>
          <option value="cpuPercent">cpuPercent</option>
          <option value="memoryPercent">memoryPercent</option>
          <option value="requestsPerMinute">requestsPerMinute</option>
        </Select>
      </div>
      <Card>
        {!data ? (
          <Spinner />
        ) : data.items.length === 0 ? (
          <EmptyState title="No monitoring events found" hint="No samples match these filters." />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Time</Th>
                <Th>Service</Th>
                <Th>Metric</Th>
                <Th>Value</Th>
                <Th>Unit</Th>
                <Th>Source</Th>
                <Th>Project</Th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {data.items.map((event) => (
                <tr key={event.id}>
                  <Td className="whitespace-nowrap">{formatDate(event.occurredAt)}</Td>
                  <Td className="font-medium text-slate-900 dark:text-slate-100">
                    {event.service}
                  </Td>
                  <Td>{event.metric}</Td>
                  <Td>{event.value}</Td>
                  <Td>{event.unit ?? "—"}</Td>
                  <Td>
                    <Badge tone={event.source === "PLATFORM" ? "info" : "neutral"}>
                      {event.source}
                    </Badge>
                  </Td>
                  <Td>{event.projectId}</Td>
                </tr>
              ))}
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
            <button
              type="button"
              className="rounded-md px-3 py-1.5 ring-1 ring-slate-300 disabled:opacity-50 dark:ring-slate-700"
              disabled={page <= 1}
              onClick={() => setPage((p) => p - 1)}
            >
              Previous
            </button>
            <button
              type="button"
              className="rounded-md px-3 py-1.5 ring-1 ring-slate-300 disabled:opacity-50 dark:ring-slate-700"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function statusTone(status: string): "success" | "warning" | "danger" | "neutral" | "info" {
  switch (status) {
    case "SUCCEEDED":
      return "success";
    case "RUNNING":
    case "PENDING":
      return "info";
    case "FAILED":
      return "danger";
    default:
      return "neutral";
  }
}

function WorkflowsView() {
  const [data, setData] = useState<ListResponse<WorkflowExecutionDTO> | null>(null);
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
      if (status) params.set("status", status);
      const result = await apiFetch<ListResponse<WorkflowExecutionDTO>>(
        `/monitoring/workflows?${params}`,
      );
      setData(result);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [page, status]);

  useEffect(() => {
    void load();
  }, [load]);

  const totalPages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  return (
    <div>
      {error && (
        <div className="mb-4">
          <Alert kind="error">{error}</Alert>
        </div>
      )}
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Select
          className="max-w-48"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value);
            setPage(1);
          }}
        >
          <option value="">All statuses</option>
          <option value="PENDING">PENDING</option>
          <option value="RUNNING">RUNNING</option>
          <option value="SUCCEEDED">SUCCEEDED</option>
          <option value="FAILED">FAILED</option>
          <option value="CANCELLED">CANCELLED</option>
        </Select>
      </div>
      <Card>
        {!data ? (
          <Spinner />
        ) : data.items.length === 0 ? (
          <EmptyState title="No executions found" hint="Run a pipeline to see it here." />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Pipeline</Th>
                <Th>Status</Th>
                <Th>Trigger</Th>
                <Th>Stage failures</Th>
                <Th>Duration</Th>
                <Th>Logs</Th>
                <Th>Started</Th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {data.items.map((execution) => {
                const failedStages = execution.stages.filter((s) => s.status === "FAILED").length;
                return (
                  <tr key={execution.id}>
                    <Td>
                      <Link
                        to={`/executions/${execution.id}`}
                        className="text-indigo-600 hover:underline dark:text-indigo-400"
                      >
                        {execution.pipelineName} v{execution.pipelineVersion}
                      </Link>
                    </Td>
                    <Td>
                      <Badge tone={statusTone(execution.status)}>{execution.status}</Badge>
                    </Td>
                    <Td>{execution.trigger}</Td>
                    <Td>
                      {failedStages > 0 ? (
                        <Badge tone="danger">{failedStages} failed</Badge>
                      ) : (
                        <span className="text-slate-400 dark:text-slate-500">None</span>
                      )}
                    </Td>
                    <Td>
                      {execution.durationMs === undefined ? "—" : `${execution.durationMs} ms`}
                    </Td>
                    <Td>{execution.logCount}</Td>
                    <Td className="whitespace-nowrap">{formatDate(execution.startedAt)}</Td>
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
            <button
              type="button"
              className="rounded-md px-3 py-1.5 ring-1 ring-slate-300 disabled:opacity-50 dark:ring-slate-700"
              disabled={page <= 1}
              onClick={() => setPage((p) => p - 1)}
            >
              Previous
            </button>
            <button
              type="button"
              className="rounded-md px-3 py-1.5 ring-1 ring-slate-300 disabled:opacity-50 dark:ring-slate-700"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
