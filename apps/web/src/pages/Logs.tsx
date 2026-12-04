import { useCallback, useEffect, useState } from "react";
import {
  ListResponse,
  LOG_SEVERITIES,
  LogEntryDTO,
  LogSeverity,
} from "@premortem/shared";
import { apiFetch } from "../lib/api";
import { errorMessage, formatDate } from "../lib/format";
import {
  Alert,
  Badge,
  Button,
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

/**
 * Phase 6 Module 2 — centralized log search. Entries are tenant-scoped by
 * the API and sensitive content is redacted server-side at ingestion;
 * redacted entries are flagged so reviewers can see content was removed.
 */
export function Logs() {
  const [data, setData] = useState<ListResponse<LogEntryDTO> | null>(null);
  const [q, setQ] = useState("");
  const [severity, setSeverity] = useState<"" | LogSeverity>("");
  const [service, setService] = useState("");
  const [requestId, setRequestId] = useState("");
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);

  /** Request-centric view: every entry sharing one requestId. */
  const [requestEntries, setRequestEntries] = useState<LogEntryDTO[] | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
      if (q) params.set("q", q);
      if (severity) params.set("severity", severity);
      if (service) params.set("service", service);
      if (requestId) params.set("requestId", requestId);
      const result = await apiFetch<ListResponse<LogEntryDTO>>(`/logs?${params}`);
      setData(result);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [page, q, severity, service, requestId]);

  useEffect(() => {
    void load();
  }, [load]);

  const openRequest = async (id: string) => {
    try {
      setRequestEntries(null);
      setRequestError(null);
      const result = await apiFetch<{ items: LogEntryDTO[] }>(`/logs/by-request/${id}`);
      setRequestEntries(result.items);
    } catch (err) {
      setRequestError(errorMessage(err));
    }
  };

  const totalPages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  return (
    <div>
      <PageHeader
        title="Logs"
        description="Structured, tenant-scoped log search across projects, environments and services."
      />

      {requestEntries && (
        <RequestView entries={requestEntries} onClose={() => setRequestEntries(null)} />
      )}
      {requestError && (
        <div className="mb-4">
          <Alert kind="error">{requestError}</Alert>
        </div>
      )}
      {error && (
        <div className="mb-4">
          <Alert kind="error">{error}</Alert>
        </div>
      )}

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Input
          className="max-w-72"
          placeholder="Search messages and fields…"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
        />
        <Select
          className="max-w-40"
          value={severity}
          onChange={(e) => {
            setSeverity(e.target.value as "" | LogSeverity);
            setPage(1);
          }}
        >
          <option value="">All severities</option>
          {LOG_SEVERITIES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </Select>
        <Input
          className="max-w-56"
          placeholder="Service"
          value={service}
          onChange={(e) => {
            setService(e.target.value);
            setPage(1);
          }}
        />
        <Input
          className="max-w-56"
          placeholder="Request id"
          value={requestId}
          onChange={(e) => {
            setRequestId(e.target.value);
            setPage(1);
          }}
        />
      </div>

      <Card>
        {!data ? (
          <Spinner />
        ) : data.items.length === 0 ? (
          <EmptyState
            title="No log entries found"
            hint="Adjust filters or ingest logs through the API / an integration."
          />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Time</Th>
                <Th>Severity</Th>
                <Th>Service</Th>
                <Th>Message</Th>
                <Th>Request</Th>
                <Th>Redaction</Th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {data.items.map((entry) => (
                <tr key={entry.id}>
                  <Td className="whitespace-nowrap">{formatDate(entry.timestamp)}</Td>
                  <Td>
                    <Badge tone={severityTone(entry.severity)}>{entry.severity}</Badge>
                  </Td>
                  <Td className="font-medium text-slate-900 dark:text-slate-100">
                    {entry.service}
                  </Td>
                  <Td className="max-w-xl">
                    <span className="block truncate">{entry.message}</span>
                  </Td>
                  <Td>
                    {entry.requestId ? (
                      <button
                        type="button"
                        onClick={() => void openRequest(entry.requestId!)}
                        className="font-mono text-xs text-indigo-600 hover:underline dark:text-indigo-400"
                      >
                        {entry.requestId}
                      </button>
                    ) : (
                      <span className="text-slate-400 dark:text-slate-500">—</span>
                    )}
                  </Td>
                  <Td>
                    {entry.redacted ? (
                      <Badge tone="warning">Redacted</Badge>
                    ) : (
                      <span className="text-slate-400 dark:text-slate-500">—</span>
                    )}
                  </Td>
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

function severityTone(severity: LogSeverity): "neutral" | "success" | "warning" | "danger" | "info" {
  switch (severity) {
    case "DEBUG":
      return "neutral";
    case "INFO":
      return "info";
    case "WARN":
      return "warning";
    case "ERROR":
    case "FATAL":
      return "danger";
    default:
      return "neutral";
  }
}

/** Request-centric investigation view: every entry sharing one requestId. */
function RequestView({ entries, onClose }: { entries: LogEntryDTO[]; onClose: () => void }) {
  const first = entries[0];
  return (
    <Card className="mb-6 p-5">
      <div className="mb-3 flex items-center justify-between">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Request {first?.requestId ?? ""}
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {entries.length} correlated log {entries.length === 1 ? "entry" : "entries"} · service{" "}
            {first?.service ?? "—"}
            {first?.correlationId ? ` · correlation ${first.correlationId}` : ""}
          </p>
        </div>
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
      </div>
      <div className="space-y-2">
        {entries.map((entry) => (
          <div
            key={entry.id}
            className="rounded-md bg-slate-50 p-3 text-sm ring-1 ring-slate-200 dark:bg-slate-800 dark:ring-slate-700"
          >
            <div className="flex items-center gap-2">
              <span className="whitespace-nowrap font-mono text-xs text-slate-500 dark:text-slate-400">
                {formatDate(entry.timestamp)}
              </span>
              <Badge tone={severityTone(entry.severity)}>{entry.severity}</Badge>
              {entry.redacted && <Badge tone="warning">Redacted</Badge>}
            </div>
            <p className="mt-1 whitespace-pre-wrap text-slate-800 dark:text-slate-200">
              {entry.message}
            </p>
            {entry.fields && Object.keys(entry.fields).length > 0 && (
              <pre className="mt-1 overflow-x-auto rounded bg-slate-100 p-2 font-mono text-xs text-slate-600 dark:bg-slate-900 dark:text-slate-300">
                {JSON.stringify(entry.fields, null, 2)}
              </pre>
            )}
          </div>
        ))}
      </div>
    </Card>
  );
}
