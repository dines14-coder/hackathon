import { FormEvent, useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import {
  EVIDENCE_KINDS,
  EvidenceKind,
  INCIDENT_TRANSITIONS,
  IncidentDTO,
  IncidentRootCauseDTO,
  ROOT_CAUSE_TYPES,
  RootCauseType,
} from "@premortem/shared";
import { apiFetch } from "../lib/api";
import { useAuth } from "../lib/auth";
import { errorMessage, formatDate } from "../lib/format";
import {
  Alert,
  Badge,
  Button,
  Card,
  Input,
  Label,
  Select,
  Spinner,
  Textarea,
} from "../components/ui";
import { incidentStatusTone, severityTone } from "./Incidents";

/**
 * Phase 6 Module 3 — incident detail with timeline, comments, evidence and
 * root-cause records. CONFIRMED vs HYPOTHESIS root causes are rendered
 * differently: only confirmed causes are presented as established fact.
 */
export function IncidentDetail() {
  const { incidentId } = useParams<{ incidentId: string }>();
  const { hasPermission } = useAuth();
  const canWrite = hasPermission("alert:write");

  const [incident, setIncident] = useState<IncidentDTO | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await apiFetch<IncidentDTO>(`/incidents/${incidentId}`);
      setIncident(result);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [incidentId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (error) {
    return <Alert kind="error">{error}</Alert>;
  }
  if (!incident) {
    return <Spinner />;
  }

  return (
    <div>
      <div className="mb-6">
        <p className="text-sm text-slate-500 dark:text-slate-400">
          <Link to="/incidents" className="text-indigo-600 hover:underline dark:text-indigo-400">
            Incidents
          </Link>{" "}
          / detail
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold text-slate-900 dark:text-slate-100">
            {incident.title}
          </h1>
          <Badge tone={severityTone(incident.severity)}>{incident.severity}</Badge>
          <Badge tone="neutral">Priority {incident.priority}</Badge>
          <Badge tone={incidentStatusTone(incident.status)}>{incident.status}</Badge>
          <Badge tone={incident.source === "ALERT" ? "info" : "neutral"}>{incident.source}</Badge>
        </div>
        <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
          Created {formatDate(incident.createdAt)} by {incident.createdBy} · assignee{" "}
          {incident.assigneeEmail ?? "unassigned"}
          {incident.resolvedAt ? ` · resolved ${formatDate(incident.resolvedAt)}` : ""}
          {incident.closedAt ? ` · closed ${formatDate(incident.closedAt)}` : ""}
        </p>
        {incident.description && (
          <p className="mt-3 whitespace-pre-wrap text-sm text-slate-700 dark:text-slate-300">
            {incident.description}
          </p>
        )}
      </div>

      {canWrite && (
        <StatusActions incident={incident} onChanged={() => void load()} />
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2">
          {canWrite && <CommentForm incidentId={incident.id} onAdded={() => void load()} />}
          {canWrite && <EvidenceForm incidentId={incident.id} onAdded={() => void load()} />}
          <RootCauses incident={incident} canWrite={canWrite} onChanged={() => void load()} />
        </div>
        <div>
          <Timeline incident={incident} />
        </div>
      </div>
    </div>
  );
}

function StatusActions({
  incident,
  onChanged,
}: {
  incident: IncidentDTO;
  onChanged: () => void;
}) {
  const transitions = INCIDENT_TRANSITIONS[incident.status];
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const transition = async (status: string) => {
    setError(null);
    setBusy(true);
    try {
      await apiFetch(`/incidents/${incident.id}`, {
        method: "PATCH",
        body: JSON.stringify({ status }),
      });
      onChanged();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="mb-6 p-4">
      {error && (
        <div className="mb-3">
          <Alert kind="error">{error}</Alert>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-slate-700 dark:text-slate-300">
          Transition to:
        </span>
        {transitions.length === 0 ? (
          <span className="text-sm text-slate-400 dark:text-slate-500">
            No further transitions (closed incidents are final).
          </span>
        ) : (
          transitions.map((status) => (
            <Button
              key={status}
              variant="secondary"
              disabled={busy}
              onClick={() => void transition(status)}
            >
              {status}
            </Button>
          ))
        )}
      </div>
    </Card>
  );
}

function CommentForm({ incidentId, onAdded }: { incidentId: string; onAdded: () => void }) {
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await apiFetch(`/incidents/${incidentId}/comments`, {
        method: "POST",
        body: JSON.stringify({ body }),
      });
      setBody("");
      onAdded();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="mb-6 p-4">
      <form onSubmit={submit}>
        {error && (
          <div className="mb-3">
            <Alert kind="error">{error}</Alert>
          </div>
        )}
        <Label>Add comment</Label>
        <Textarea
          className="mt-1"
          required
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder="Progress notes, findings, next steps…"
        />
        <div className="mt-3">
          <Button type="submit" disabled={busy || body.trim().length === 0}>
            {busy ? "Posting…" : "Post comment"}
          </Button>
        </div>
      </form>
    </Card>
  );
}

function EvidenceForm({ incidentId, onAdded }: { incidentId: string; onAdded: () => void }) {
  const [kind, setKind] = useState<EvidenceKind>("LOG");
  const [refId, setRefId] = useState("");
  const [summary, setSummary] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await apiFetch(`/incidents/${incidentId}/evidence`, {
        method: "POST",
        body: JSON.stringify({ kind, refId, summary: summary || undefined }),
      });
      setRefId("");
      setSummary("");
      onAdded();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="mb-6 p-4">
      <form onSubmit={submit} className="grid gap-3 sm:grid-cols-3">
        {error && (
          <div className="sm:col-span-3">
            <Alert kind="error">{error}</Alert>
          </div>
        )}
        <div>
          <Label>Evidence kind</Label>
          <Select value={kind} onChange={(e) => setKind(e.target.value as EvidenceKind)}>
            {EVIDENCE_KINDS.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label>Reference id</Label>
          <Input required value={refId} onChange={(e) => setRefId(e.target.value)} />
        </div>
        <div className="sm:col-span-3">
          <Label>Summary (optional)</Label>
          <Input value={summary} onChange={(e) => setSummary(e.target.value)} />
        </div>
        <div className="sm:col-span-3">
          <Button type="submit" disabled={busy || refId.trim().length === 0}>
            {busy ? "Adding…" : "Attach evidence"}
          </Button>
        </div>
      </form>
    </Card>
  );
}

function RootCauses({
  incident,
  canWrite,
  onChanged,
}: {
  incident: IncidentDTO;
  canWrite: boolean;
  onChanged: () => void;
}) {
  return (
    <Card className="p-4">
      <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
        Root-cause analysis
      </h2>
      {incident.rootCauses.length === 0 ? (
        <p className="mt-2 text-sm text-slate-400 dark:text-slate-500">
          No root-cause records yet. Confirmed causes and unverified hypotheses are tracked
          separately.
        </p>
      ) : (
        <div className="mt-3 space-y-3">
          {incident.rootCauses.map((rca) => (
            <RootCauseCard
              key={rca.id}
              incidentId={incident.id}
              rca={rca}
              canWrite={canWrite}
              onChanged={onChanged}
            />
          ))}
        </div>
      )}
      {canWrite && <RootCauseForm incidentId={incident.id} onAdded={onChanged} />}
    </Card>
  );
}

function RootCauseCard({
  incidentId,
  rca,
  canWrite,
  onChanged,
}: {
  incidentId: string;
  rca: IncidentRootCauseDTO;
  canWrite: boolean;
  onChanged: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const setType = async (type: RootCauseType) => {
    setError(null);
    setBusy(true);
    try {
      await apiFetch(`/incidents/${incidentId}/root-causes/${rca.id}`, {
        method: "PATCH",
        body: JSON.stringify({ type }),
      });
      onChanged();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className={`rounded-md p-3 ring-1 ${
        rca.type === "CONFIRMED"
          ? "bg-emerald-50 ring-emerald-200 dark:bg-emerald-950 dark:ring-emerald-900"
          : "bg-amber-50 ring-amber-200 dark:bg-amber-950 dark:ring-amber-900"
      }`}
    >
      {error && (
        <div className="mb-2">
          <Alert kind="error">{error}</Alert>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          {rca.title}
        </span>
        {rca.type === "CONFIRMED" ? (
          <Badge tone="success">CONFIRMED</Badge>
        ) : (
          <Badge tone="warning">HYPOTHESIS</Badge>
        )}
        <span className="text-xs text-slate-500 dark:text-slate-400">
          {rca.createdBy} · {formatDate(rca.createdAt)}
        </span>
      </div>
      <p className="mt-1 whitespace-pre-wrap text-sm text-slate-700 dark:text-slate-300">
        {rca.description}
      </p>
      {rca.evidence.length > 0 && (
        <ul className="mt-2 space-y-1 text-xs text-slate-600 dark:text-slate-400">
          {rca.evidence.map((evidence, index) => (
            <li key={index}>
              <span className="font-medium">{evidence.kind}</span> {evidence.refId}
              {evidence.summary ? ` — ${evidence.summary}` : ""}
            </li>
          ))}
        </ul>
      )}
      {canWrite && rca.type === "HYPOTHESIS" && (
        <div className="mt-2">
          <Button variant="secondary" disabled={busy} onClick={() => void setType("CONFIRMED")}>
            {busy ? "Updating…" : "Mark CONFIRMED"}
          </Button>
        </div>
      )}
    </div>
  );
}

function RootCauseForm({ incidentId, onAdded }: { incidentId: string; onAdded: () => void }) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [type, setType] = useState<RootCauseType>("HYPOTHESIS");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await apiFetch(`/incidents/${incidentId}/root-causes`, {
        method: "POST",
        body: JSON.stringify({ title, description, type, evidence: [] }),
      });
      setTitle("");
      setDescription("");
      onAdded();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="mt-4 grid gap-3 border-t border-slate-200 pt-4 dark:border-slate-800">
      {error && (
        <div>
          <Alert kind="error">{error}</Alert>
        </div>
      )}
      <div>
        <Label>Root-cause title</Label>
        <Input required minLength={3} value={title} onChange={(e) => setTitle(e.target.value)} />
      </div>
      <div>
        <Label>Description</Label>
        <Textarea required value={description} onChange={(e) => setDescription(e.target.value)} />
      </div>
      <div>
        <Label>Type</Label>
        <Select value={type} onChange={(e) => setType(e.target.value as RootCauseType)}>
          {ROOT_CAUSE_TYPES.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </Select>
        <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">
          Record HYPOTHESIS until evidence confirms the cause.
        </p>
      </div>
      <div>
        <Button type="submit" disabled={busy || title.trim().length < 3}>
          {busy ? "Adding…" : "Add root cause"}
        </Button>
      </div>
    </form>
  );
}

function Timeline({ incident }: { incident: IncidentDTO }) {
  // Newest first for readability; the API preserves insertion order.
  const events = [...incident.timeline].reverse();
  return (
    <Card className="p-4">
      <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Timeline</h2>
      {events.length === 0 ? (
        <p className="mt-2 text-sm text-slate-400 dark:text-slate-500">No timeline events.</p>
      ) : (
        <ol className="mt-3 space-y-3 border-l border-slate-200 pl-4 dark:border-slate-800">
          {events.map((event) => (
            <li key={event.id} className="relative">
              <span className="absolute -left-[21px] top-1 h-2 w-2 rounded-full bg-indigo-400 dark:bg-indigo-500" />
              <p className="text-xs font-medium uppercase tracking-wide text-slate-400 dark:text-slate-500">
                {event.type}
              </p>
              <p className="text-sm text-slate-700 dark:text-slate-300">{event.message}</p>
              <p className="text-xs text-slate-400 dark:text-slate-500">
                {event.actorEmail} · {formatDate(event.createdAt)}
              </p>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}
