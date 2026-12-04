import { FormEvent, useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  CRITICALITIES,
  ListResponse,
  PROJECT_STATUSES,
  ProjectDTO,
  ProjectStatus,
} from "@premortem/shared";
import { apiFetch } from "../lib/api";
import { useAuth } from "../lib/auth";
import { errorMessage, shortDate } from "../lib/format";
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

const CRITICALITY_TONES: Record<ProjectDTO["criticality"], "neutral" | "info" | "warning" | "danger"> = {
  LOW: "neutral",
  MEDIUM: "info",
  HIGH: "warning",
  CRITICAL: "danger",
};

const PAGE_SIZE = 10;

export function Projects() {
  const { hasPermission } = useAuth();
  const canWrite = hasPermission("project:write");

  const [data, setData] = useState<ListResponse<ProjectDTO> | null>(null);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<"" | ProjectStatus>("");
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
      if (q) params.set("q", q);
      if (status) params.set("status", status);
      const result = await apiFetch<ListResponse<ProjectDTO>>(`/projects?${params}`);
      setData(result);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [q, status, page]);

  useEffect(() => {
    void load();
  }, [load]);

  const totalPages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  return (
    <div>
      <PageHeader
        title="Projects"
        description="Register the applications this platform protects."
        actions={
          canWrite ? (
            <Button onClick={() => setShowForm((v) => !v)}>
              {showForm ? "Cancel" : "New project"}
            </Button>
          ) : undefined
        }
      />

      {showForm && canWrite && (
        <CreateProjectForm
          onCreated={() => {
            setShowForm(false);
            void load();
          }}
        />
      )}

      {error && <Alert kind="error">{error}</Alert>}

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Input
          className="max-w-xs"
          placeholder="Search name, code or description…"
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
            setStatus(e.target.value as "" | ProjectStatus);
            setPage(1);
          }}
        >
          <option value="">All statuses</option>
          {PROJECT_STATUSES.map((s) => (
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
          <EmptyState title="No projects found" hint="Create one to get started." />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Code</Th>
                <Th>Name</Th>
                <Th>Criticality</Th>
                <Th>Status</Th>
                <Th>Environments</Th>
                <Th>Updated</Th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {data.items.map((project) => (
                <tr key={project.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                  <Td>
                    <Link
                      to={`/projects/${project.id}`}
                      className="font-mono text-sm font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                    >
                      {project.code}
                    </Link>
                  </Td>
                  <Td>
                    <Link
                      to={`/projects/${project.id}`}
                      className="font-medium text-slate-900 hover:underline dark:text-slate-100"
                    >
                      {project.name}
                    </Link>
                  </Td>
                  <Td>
                    <Badge tone={CRITICALITY_TONES[project.criticality]}>
                      {project.criticality}
                    </Badge>
                  </Td>
                  <Td>
                    <Badge tone={project.status === "ACTIVE" ? "success" : "neutral"}>
                      {project.status}
                    </Badge>
                  </Td>
                  <Td>{project.environmentCount}</Td>
                  <Td className="whitespace-nowrap">{shortDate(project.updatedAt)}</Td>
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

function CreateProjectForm({ onCreated }: { onCreated: () => void }) {
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [appType, setAppType] = useState("");
  const [department, setDepartment] = useState("");
  const [techStack, setTechStack] = useState("");
  const [repositoryUrl, setRepositoryUrl] = useState("");
  const [criticality, setCriticality] = useState<ProjectDTO["criticality"]>("MEDIUM");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await apiFetch("/projects", {
        method: "POST",
        body: JSON.stringify({
          code,
          name,
          description: description || undefined,
          appType: appType || undefined,
          department: department || undefined,
          techStack: techStack
            .split(",")
            .map((t) => t.trim())
            .filter(Boolean),
          repositoryUrl: repositoryUrl || undefined,
          criticality,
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
          <Label>Code</Label>
          <Input
            required
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="e.g. PAYMENTS-API"
            pattern="[A-Za-z0-9][A-Za-z0-9-]{1,19}"
            title="2–20 letters, digits or dashes"
          />
        </div>
        <div>
          <Label>Name</Label>
          <Input required value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="sm:col-span-2">
          <Label>Description</Label>
          <Textarea value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        <div>
          <Label>Application type</Label>
          <Input value={appType} onChange={(e) => setAppType(e.target.value)} placeholder="e.g. API service" />
        </div>
        <div>
          <Label>Department</Label>
          <Input value={department} onChange={(e) => setDepartment(e.target.value)} />
        </div>
        <div>
          <Label>Tech stack (comma-separated)</Label>
          <Input
            value={techStack}
            onChange={(e) => setTechStack(e.target.value)}
            placeholder="Node.js, PostgreSQL, Redis"
          />
        </div>
        <div>
          <Label>Repository URL</Label>
          <Input
            type="url"
            value={repositoryUrl}
            onChange={(e) => setRepositoryUrl(e.target.value)}
            placeholder="https://…"
          />
        </div>
        <div>
          <Label>Business criticality</Label>
          <Select
            value={criticality}
            onChange={(e) => setCriticality(e.target.value as ProjectDTO["criticality"])}
          >
            {CRITICALITIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex items-end sm:col-span-2">
          <Button type="submit" disabled={busy}>
            {busy ? "Creating…" : "Create project"}
          </Button>
        </div>
      </form>
    </Card>
  );
}
