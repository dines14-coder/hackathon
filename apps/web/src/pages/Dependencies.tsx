import { FormEvent, useCallback, useEffect, useState } from "react";
import {
  DependencyCheckDTO,
  DependencyDTO,
  DEPENDENCY_KINDS,
  DependencyKind,
  HEALTH_STATUSES,
  HealthStatus,
  ListResponse,
} from "@premortem/shared";
import { apiFetch } from "../lib/api";
import { useAuth } from "../lib/auth";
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

const PAGE_SIZE = 15;

/**
 * Phase 6 Module 4 — dependency registry and health. URL targets are
 * SSRF-validated server-side; checks run against real sources (guarded HTTP,
 * integration status) or report honest UNKNOWN when no authorized collector
 * is connected.
 */
export function Dependencies() {
  const { hasPermission } = useAuth();
  const canWrite = hasPermission("monitoring:write");

  const [data, setData] = useState<ListResponse<DependencyDTO> | null>(null);
  const [kind, setKind] = useState<"" | DependencyKind>("");
  const [status, setStatus] = useState<"" | HealthStatus>("");
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [checksFor, setChecksFor] = useState<DependencyDTO | null>(null);

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
      if (kind) params.set("kind", kind);
      if (status) params.set("status", status);
      const result = await apiFetch<ListResponse<DependencyDTO>>(`/dependencies?${params}`);
      setData(result);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [page, kind, status]);

  useEffect(() => {
    void load();
  }, [load]);

  const check = async (dependency: DependencyDTO) => {
    try {
      await apiFetch(`/dependencies/${dependency.id}/check`, { method: "POST" });
      void load();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const toggleEnabled = async (dependency: DependencyDTO) => {
    try {
      await apiFetch(`/dependencies/${dependency.id}`, {
        method: "PATCH",
        body: JSON.stringify({ enabled: !dependency.enabled }),
      });
      void load();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const remove = async (dependency: DependencyDTO) => {
    if (!window.confirm(`Delete dependency “${dependency.name}”?`)) return;
    try {
      await apiFetch<void>(`/dependencies/${dependency.id}`, { method: "DELETE" });
      void load();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const totalPages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  return (
    <div>
      <PageHeader
        title="Dependencies"
        description="Health of internal APIs, external endpoints, databases, jobs and integrations."
        actions={
          canWrite ? (
            <Button onClick={() => setShowForm((v) => !v)}>
              {showForm ? "Cancel" : "New dependency"}
            </Button>
          ) : undefined
        }
      />

      {checksFor && (
        <ChecksPanel dependency={checksFor} onClose={() => setChecksFor(null)} />
      )}

      {showForm && canWrite && (
        <CreateDependencyForm
          onCreated={() => {
            setShowForm(false);
            void load();
          }}
        />
      )}

      {error && (
        <div className="mb-4">
          <Alert kind="error">{error}</Alert>
        </div>
      )}

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Select
          className="max-w-52"
          value={kind}
          onChange={(e) => {
            setKind(e.target.value as "" | DependencyKind);
            setPage(1);
          }}
        >
          <option value="">All kinds</option>
          {DEPENDENCY_KINDS.map((k) => (
            <option key={k} value={k}>
              {k}
            </option>
          ))}
        </Select>
        <Select
          className="max-w-44"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as "" | HealthStatus);
            setPage(1);
          }}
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
        {!data ? (
          <Spinner />
        ) : data.items.length === 0 ? (
          <EmptyState
            title="No dependencies registered"
            hint="Register internal APIs, external endpoints, databases, jobs or integrations."
          />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Name</Th>
                <Th>Kind</Th>
                <Th>Target</Th>
                <Th>Status</Th>
                <Th>Failures</Th>
                <Th>Latency</Th>
                <Th>Last checked</Th>
                <Th>Enabled</Th>
                {canWrite && <Th />}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {data.items.map((dependency) => (
                <tr key={dependency.id}>
                  <Td className="font-medium text-slate-900 dark:text-slate-100">
                    {dependency.name}
                  </Td>
                  <Td>
                    <Badge tone="neutral">{dependency.kind}</Badge>
                  </Td>
                  <Td className="max-w-56">
                    <span className="block truncate">
                      {dependency.url ?? dependency.host ?? dependency.integrationId ?? "—"}
                    </span>
                  </Td>
                  <Td>
                    <Badge tone={healthTone(dependency.status)}>{dependency.status}</Badge>
                  </Td>
                  <Td>
                    {dependency.consecutiveFailures > 0 ? (
                      <Badge tone="danger">{dependency.consecutiveFailures}</Badge>
                    ) : (
                      <span className="text-slate-400 dark:text-slate-500">0</span>
                    )}
                  </Td>
                  <Td>
                    {dependency.lastLatencyMs === undefined
                      ? "—"
                      : `${dependency.lastLatencyMs} ms`}
                  </Td>
                  <Td className="whitespace-nowrap">{formatDate(dependency.lastCheckedAt)}</Td>
                  <Td>
                    <Badge tone={dependency.enabled ? "success" : "neutral"}>
                      {dependency.enabled ? "Yes" : "No"}
                    </Badge>
                  </Td>
                  {canWrite && (
                    <Td className="whitespace-nowrap text-right">
                      <Button variant="ghost" onClick={() => setChecksFor(dependency)}>
                        Checks
                      </Button>
                      <Button variant="ghost" onClick={() => void check(dependency)}>
                        Check now
                      </Button>
                      <Button variant="ghost" onClick={() => void toggleEnabled(dependency)}>
                        {dependency.enabled ? "Disable" : "Enable"}
                      </Button>
                      <Button variant="ghost" onClick={() => void remove(dependency)}>
                        Delete
                      </Button>
                    </Td>
                  )}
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

function healthTone(status: HealthStatus): "neutral" | "success" | "warning" | "danger" {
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

function ChecksPanel({ dependency, onClose }: { dependency: DependencyDTO; onClose: () => void }) {
  const [checks, setChecks] = useState<DependencyCheckDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiFetch<{ items: DependencyCheckDTO[] }>(`/dependencies/${dependency.id}/checks?limit=20`)
      .then((result) => {
        if (!cancelled) setChecks(result.items);
      })
      .catch((err) => {
        if (!cancelled) setError(errorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, [dependency.id]);

  return (
    <Card className="mb-6 p-4">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          Check history — {dependency.name}
        </h2>
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
      </div>
      {error && (
        <div className="mb-3">
          <Alert kind="error">{error}</Alert>
        </div>
      )}
      {!checks ? (
        <Spinner />
      ) : checks.length === 0 ? (
        <EmptyState title="No checks recorded" hint="Run a check to populate the history." />
      ) : (
        <Table>
          <thead>
            <tr>
              <Th>Checked</Th>
              <Th>Status</Th>
              <Th>HTTP</Th>
              <Th>Latency</Th>
              <Th>Error</Th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
            {checks.map((check) => (
              <tr key={check.id}>
                <Td className="whitespace-nowrap">{formatDate(check.checkedAt)}</Td>
                <Td>
                  <Badge tone={healthTone(check.status)}>{check.status}</Badge>
                </Td>
                <Td>{check.httpStatus ?? "—"}</Td>
                <Td>{check.latencyMs === undefined ? "—" : `${check.latencyMs} ms`}</Td>
                <Td className="max-w-64">
                  <span className="block truncate">{check.error ?? "—"}</span>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </Card>
  );
}

function CreateDependencyForm({ onCreated }: { onCreated: () => void }) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<DependencyKind>("INTERNAL_API");
  const [url, setUrl] = useState("");
  const [host, setHost] = useState("");
  const [projectId, setProjectId] = useState("");
  const [environmentId, setEnvironmentId] = useState("");
  const [integrationId, setIntegrationId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const needsUrl = kind === "INTERNAL_API" || kind === "EXTERNAL_ENDPOINT";
  const needsIntegration = kind === "JOB" || kind === "INTEGRATION";

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await apiFetch("/dependencies", {
        method: "POST",
        body: JSON.stringify({
          name,
          kind,
          url: needsUrl ? url : undefined,
          host: host || undefined,
          projectId: projectId || undefined,
          environmentId: environmentId || undefined,
          integrationId: needsIntegration ? integrationId : undefined,
        }),
      });
      onCreated();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="mb-6 p-5">
      <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        {error && (
          <div className="sm:col-span-2">
            <Alert kind="error">{error}</Alert>
          </div>
        )}
        <div>
          <Label>Name</Label>
          <Input required value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div>
          <Label>Kind</Label>
          <Select value={kind} onChange={(e) => setKind(e.target.value as DependencyKind)}>
            {DEPENDENCY_KINDS.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </Select>
        </div>
        {needsUrl && (
          <div className="sm:col-span-2">
            <Label>URL (SSRF-validated against the configured allowlist)</Label>
            <Input
              required
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://…"
            />
          </div>
        )}
        {needsIntegration && (
          <div>
            <Label>Integration id (existing integration)</Label>
            <Input
              required
              value={integrationId}
              onChange={(e) => setIntegrationId(e.target.value)}
            />
          </div>
        )}
        <div>
          <Label>Display host (optional)</Label>
          <Input value={host} onChange={(e) => setHost(e.target.value)} />
        </div>
        <div>
          <Label>Project id (optional)</Label>
          <Input value={projectId} onChange={(e) => setProjectId(e.target.value)} />
        </div>
        <div>
          <Label>Environment id (optional)</Label>
          <Input value={environmentId} onChange={(e) => setEnvironmentId(e.target.value)} />
        </div>
        <div className="sm:col-span-2">
          <p className="text-xs text-slate-400 dark:text-slate-500">
            DATABASE/JOB dependencies report UNKNOWN until an authorized collector (integration)
            is connected — checks are never simulated.
          </p>
        </div>
        <div className="flex items-end sm:col-span-2">
          <Button type="submit" disabled={busy || name.trim().length === 0}>
            {busy ? "Creating…" : "Create dependency"}
          </Button>
        </div>
      </form>
    </Card>
  );
}
