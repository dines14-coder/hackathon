import { FormEvent, useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  IncidentDTO,
  INCIDENT_PRIORITIES,
  INCIDENT_SEVERITIES,
  INCIDENT_STATUSES,
  IncidentPriority,
  IncidentSeverity,
  IncidentStatus,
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
  Textarea,
  Th,
} from "../components/ui";

const PAGE_SIZE = 15;

/**
 * Phase 6 Module 3 — incident management. Automatic incidents arrive from
 * alert rules (source ALERT); manual incidents are created here. Reads need
 * monitoring:read, mutations alert:write.
 */
export function Incidents() {
  const { hasPermission } = useAuth();
  const canWrite = hasPermission("alert:write");

  const [data, setData] = useState<ListResponse<IncidentDTO> | null>(null);
  const [status, setStatus] = useState<"" | IncidentStatus>("");
  const [severity, setSeverity] = useState<"" | IncidentSeverity>("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
      if (status) params.set("status", status);
      if (severity) params.set("severity", severity);
      if (q) params.set("q", q);
      const result = await apiFetch<ListResponse<IncidentDTO>>(`/incidents?${params}`);
      setData(result);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [page, status, severity, q]);

  useEffect(() => {
    void load();
  }, [load]);

  const totalPages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  return (
    <div>
      <PageHeader
        title="Incidents"
        description="Operational response tracking with timelines, evidence and root-cause analysis."
        actions={
          canWrite ? (
            <Button onClick={() => setShowForm((v) => !v)}>
              {showForm ? "Cancel" : "New incident"}
            </Button>
          ) : undefined
        }
      />

      {showForm && canWrite && (
        <CreateIncidentForm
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
        <Input
          className="max-w-72"
          placeholder="Search title…"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
        />
        <Select
          className="max-w-44"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as "" | IncidentStatus);
            setPage(1);
          }}
        >
          <option value="">All statuses</option>
          {INCIDENT_STATUSES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </Select>
        <Select
          className="max-w-44"
          value={severity}
          onChange={(e) => {
            setSeverity(e.target.value as "" | IncidentSeverity);
            setPage(1);
          }}
        >
          <option value="">All severities</option>
          {INCIDENT_SEVERITIES.map((s) => (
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
            title="No incidents found"
            hint="Incidents are created manually or automatically by alert rules."
          />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Title</Th>
                <Th>Severity</Th>
                <Th>Priority</Th>
                <Th>Status</Th>
                <Th>Source</Th>
                <Th>Assignee</Th>
                <Th>Created</Th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {data.items.map((incident) => (
                <tr key={incident.id}>
                  <Td>
                    <Link
                      to={`/incidents/${incident.id}`}
                      className="font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                    >
                      {incident.title}
                    </Link>
                  </Td>
                  <Td>
                    <Badge tone={severityTone(incident.severity)}>{incident.severity}</Badge>
                  </Td>
                  <Td>{incident.priority}</Td>
                  <Td>
                    <Badge tone={incidentStatusTone(incident.status)}>{incident.status}</Badge>
                  </Td>
                  <Td>
                    <Badge tone={incident.source === "ALERT" ? "info" : "neutral"}>
                      {incident.source}
                    </Badge>
                  </Td>
                  <Td>{incident.assigneeEmail ?? "—"}</Td>
                  <Td className="whitespace-nowrap">{formatDate(incident.createdAt)}</Td>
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

export function severityTone(
  severity: IncidentSeverity,
): "neutral" | "success" | "warning" | "danger" | "info" {
  switch (severity) {
    case "LOW":
      return "neutral";
    case "MEDIUM":
      return "info";
    case "HIGH":
      return "warning";
    case "CRITICAL":
      return "danger";
    default:
      return "neutral";
  }
}

export function incidentStatusTone(
  status: IncidentStatus,
): "neutral" | "success" | "warning" | "danger" | "info" {
  switch (status) {
    case "OPEN":
      return "danger";
    case "ACKNOWLEDGED":
      return "warning";
    case "INVESTIGATING":
      return "info";
    case "RESOLVED":
      return "success";
    case "CLOSED":
      return "neutral";
    default:
      return "neutral";
  }
}

function CreateIncidentForm({ onCreated }: { onCreated: () => void }) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [severity, setSeverity] = useState<IncidentSeverity>("MEDIUM");
  const [priority, setPriority] = useState<IncidentPriority>("P3");
  const [projectId, setProjectId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await apiFetch("/incidents", {
        method: "POST",
        body: JSON.stringify({
          title,
          description: description || undefined,
          severity,
          priority,
          projectId: projectId || undefined,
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
        <div className="sm:col-span-2">
          <Label>Title</Label>
          <Input required minLength={3} value={title} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div>
          <Label>Severity</Label>
          <Select value={severity} onChange={(e) => setSeverity(e.target.value as IncidentSeverity)}>
            {INCIDENT_SEVERITIES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label>Priority</Label>
          <Select value={priority} onChange={(e) => setPriority(e.target.value as IncidentPriority)}>
            {INCIDENT_PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label>Project id (optional)</Label>
          <Input value={projectId} onChange={(e) => setProjectId(e.target.value)} />
        </div>
        <div className="sm:col-span-2">
          <Label>Description</Label>
          <Textarea value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        <div className="flex items-end sm:col-span-2">
          <Button type="submit" disabled={busy}>
            {busy ? "Creating…" : "Create incident"}
          </Button>
        </div>
      </form>
    </Card>
  );
}
