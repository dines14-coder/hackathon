import { FormEvent, useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  ENVIRONMENT_KIND_LABELS,
  ENVIRONMENT_KINDS,
  EnvironmentDTO,
  EnvironmentKind,
  ListResponse,
  ProjectDTO,
  ROLES,
  ROLE_LABELS,
  Role,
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
  Textarea,
} from "../components/ui";

const PAGE_SIZE = 15;

export function Environments() {
  const { hasPermission } = useAuth();
  const canWrite = hasPermission("environment:write");

  const [data, setData] = useState<ListResponse<EnvironmentDTO> | null>(null);
  const [kind, setKind] = useState<"" | EnvironmentKind>("");
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
      if (kind) params.set("kind", kind);
      const result = await apiFetch<ListResponse<EnvironmentDTO>>(`/environments?${params}`);
      setData(result);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [kind, page]);

  useEffect(() => {
    void load();
  }, [load]);

  const remove = async (env: EnvironmentDTO) => {
    if (!window.confirm(`Delete environment “${env.name}”? This cannot be undone.`)) return;
    try {
      await apiFetch<void>(`/environments/${env.id}`, { method: "DELETE" });
      void load();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const totalPages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  return (
    <div>
      <PageHeader
        title="Environments"
        description="Runtime targets for projects. Production environments have stricter access."
        actions={
          canWrite ? (
            <Button onClick={() => setShowForm((v) => !v)}>
              {showForm ? "Cancel" : "New environment"}
            </Button>
          ) : undefined
        }
      />

      {showForm && canWrite && (
        <CreateEnvironmentForm
          onCreated={() => {
            setShowForm(false);
            void load();
          }}
        />
      )}

      {error && <Alert kind="error">{error}</Alert>}

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Select
          className="max-w-48"
          value={kind}
          onChange={(e) => {
            setKind(e.target.value as "" | EnvironmentKind);
            setPage(1);
          }}
        >
          <option value="">All kinds</option>
          {ENVIRONMENT_KINDS.map((k) => (
            <option key={k} value={k}>
              {ENVIRONMENT_KIND_LABELS[k]}
            </option>
          ))}
        </Select>
      </div>

      <Card>
        {!data ? (
          <Spinner />
        ) : data.items.length === 0 ? (
          <EmptyState title="No environments found" hint="Create one to get started." />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Name</Th>
                <Th>Project</Th>
                <Th>Kind</Th>
                <Th>Production</Th>
                <Th>Base URL</Th>
                <Th>Restricted to</Th>
                <Th>Created</Th>
                {canWrite && <Th />}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {data.items.map((env) => (
                <tr key={env.id}>
                  <Td className="font-medium text-slate-900 dark:text-slate-100">{env.name}</Td>
                  <Td>
                    <Link
                      to={`/projects/${env.projectId}`}
                      className="text-indigo-600 hover:underline dark:text-indigo-400"
                    >
                      {env.projectName}
                    </Link>
                  </Td>
                  <Td>
                    <Badge tone={env.kind === "PRODUCTION" ? "danger" : "neutral"}>
                      {ENVIRONMENT_KIND_LABELS[env.kind]}
                    </Badge>
                  </Td>
                  <Td>
                    {env.isProduction ? (
                      <Badge tone="danger">Yes</Badge>
                    ) : (
                      <span className="text-slate-400 dark:text-slate-500">No</span>
                    )}
                  </Td>
                  <Td className="max-w-56 truncate">{env.baseUrl ?? "—"}</Td>
                  <Td>{env.requireRole ? ROLE_LABELS[env.requireRole] : "—"}</Td>
                  <Td className="whitespace-nowrap">{formatDate(env.createdAt)}</Td>
                  {canWrite && (
                    <Td className="text-right">
                      <Button variant="ghost" onClick={() => void remove(env)}>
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

function CreateEnvironmentForm({ onCreated }: { onCreated: () => void }) {
  const [projects, setProjects] = useState<ProjectDTO[]>([]);
  const [projectId, setProjectId] = useState("");
  const [name, setName] = useState("");
  const [kind, setKind] = useState<EnvironmentKind>("DEVELOPMENT");
  const [baseUrl, setBaseUrl] = useState("");
  const [description, setDescription] = useState("");
  const [requireRole, setRequireRole] = useState<"" | Role>("");
  const [isProduction, setIsProduction] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const result = await apiFetch<ListResponse<ProjectDTO>>("/projects?pageSize=100");
        if (!cancelled) {
          setProjects(result.items);
          setProjectId((current) => current || result.items[0]?.id || "");
        }
      } catch (err) {
        if (!cancelled) setError(errorMessage(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await apiFetch("/environments", {
        method: "POST",
        body: JSON.stringify({
          projectId,
          name,
          kind,
          baseUrl: baseUrl || undefined,
          description: description || undefined,
          requireRole: requireRole || undefined,
          isProduction: kind === "CUSTOM" ? isProduction : undefined,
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
          <Label>Project</Label>
          <Select required value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            {projects.length === 0 && <option value="">No projects yet</option>}
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.code} — {p.name}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label>Name</Label>
          <Input required value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div>
          <Label>Kind</Label>
          <Select value={kind} onChange={(e) => setKind(e.target.value as EnvironmentKind)}>
            {ENVIRONMENT_KINDS.map((k) => (
              <option key={k} value={k}>
                {ENVIRONMENT_KIND_LABELS[k]}
              </option>
            ))}
          </Select>
          <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">
            PRODUCTION is always production. CUSTOM may opt in below.
          </p>
        </div>
        <div>
          <Label>Minimum role for restricted details</Label>
          <Select value={requireRole} onChange={(e) => setRequireRole(e.target.value as "" | Role)}>
            <option value="">None</option>
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABELS[r]}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label>Base URL</Label>
          <Input
            type="url"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="https://…"
          />
        </div>
        <div className="sm:col-span-2">
          <Label>Description</Label>
          <Textarea value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        {kind === "CUSTOM" && (
          <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300">
            <input
              type="checkbox"
              checked={isProduction}
              onChange={(e) => setIsProduction(e.target.checked)}
            />
            Treat as production (production delete rules apply)
          </label>
        )}
        <div className="flex items-end sm:col-span-2">
          <Button type="submit" disabled={busy || projects.length === 0}>
            {busy ? "Creating…" : "Create environment"}
          </Button>
        </div>
      </form>
    </Card>
  );
}
