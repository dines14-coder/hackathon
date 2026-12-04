import { FormEvent, ReactNode, useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  CRITICALITIES,
  ENVIRONMENT_KIND_LABELS,
  EnvironmentDTO,
  ListResponse,
  ProjectDTO,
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

const PAGE_SIZE = 25;

export function ProjectDetail() {
  const { projectId = "" } = useParams();
  const navigate = useNavigate();
  const { hasPermission } = useAuth();
  const canWrite = hasPermission("project:write");
  const canDelete = hasPermission("project:delete");

  const [project, setProject] = useState<ProjectDTO | null>(null);
  const [environments, setEnvironments] = useState<EnvironmentDTO[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [p, envs] = await Promise.all([
        apiFetch<ProjectDTO>(`/projects/${projectId}`),
        apiFetch<ListResponse<EnvironmentDTO>>(
          `/environments?projectId=${encodeURIComponent(projectId)}&pageSize=${PAGE_SIZE}`,
        ),
      ]);
      setProject(p);
      setEnvironments(envs.items);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  const setArchived = async (archived: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const updated = await apiFetch<ProjectDTO>(`/projects/${projectId}/archive`, {
        method: "POST",
        body: JSON.stringify({ archived }),
      });
      setProject(updated);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!window.confirm("Delete this project and its environments? This cannot be undone.")) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await apiFetch<void>(`/projects/${projectId}`, { method: "DELETE" });
      navigate("/projects");
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  if (error) return <Alert kind="error">{error}</Alert>;
  if (!project) return <Spinner />;

  return (
    <div>
      <PageHeader
        title={`${project.code} — ${project.name}`}
        description={project.description}
        actions={
          <div className="flex gap-2">
            {canWrite && (
              <>
                <Button variant="secondary" disabled={busy} onClick={() => setEditing((v) => !v)}>
                  {editing ? "Cancel" : "Edit"}
                </Button>
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() => void setArchived(project.status !== "ARCHIVED")}
                >
                  {project.status === "ARCHIVED" ? "Restore" : "Archive"}
                </Button>
              </>
            )}
            {canDelete && project.status === "ARCHIVED" && (
              <Button variant="danger" disabled={busy} onClick={() => void remove()}>
                Delete
              </Button>
            )}
          </div>
        }
      />

      <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <DetailCard label="Status">
          <Badge tone={project.status === "ACTIVE" ? "success" : "neutral"}>
            {project.status}
          </Badge>
        </DetailCard>
        <DetailCard label="Business criticality">{project.criticality}</DetailCard>
        <DetailCard label="Application type">{project.appType ?? "—"}</DetailCard>
        <DetailCard label="Department">{project.department ?? "—"}</DetailCard>
        <DetailCard label="Tech stack">
          {project.techStack.length ? project.techStack.join(", ") : "—"}
        </DetailCard>
        <DetailCard label="Repository">
          {project.repositoryUrl ? (
            <a
              href={project.repositoryUrl}
              target="_blank"
              rel="noreferrer"
              className="text-indigo-600 hover:underline dark:text-indigo-400"
            >
              {project.repositoryUrl}
            </a>
          ) : (
            "—"
          )}
        </DetailCard>
        <DetailCard label="Owner">{project.ownerName ?? "—"}</DetailCard>
        <DetailCard label="Created">{formatDate(project.createdAt)}</DetailCard>
      </div>

      {editing && canWrite && (
        <EditProjectForm
          project={project}
          onSaved={(updated) => {
            setProject(updated);
            setEditing(false);
          }}
          onCancel={() => setEditing(false)}
        />
      )}

      <h2 className="mb-3 text-lg font-semibold text-slate-900 dark:text-slate-100">
        Environments
      </h2>
      <Card>
        {environments.length === 0 ? (
          <EmptyState
            title="No environments"
            hint={
              <span>
                Add one on the{" "}
                <Link to="/environments" className="text-indigo-600 hover:underline dark:text-indigo-400">
                  Environments
                </Link>{" "}
                page.
              </span>
            }
          />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Name</Th>
                <Th>Kind</Th>
                <Th>Production</Th>
                <Th>Restricted to</Th>
                <Th>Created</Th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {environments.map((env) => (
                <tr key={env.id}>
                  <Td className="font-medium text-slate-900 dark:text-slate-100">{env.name}</Td>
                  <Td>
                    <Badge tone={env.kind === "PRODUCTION" ? "danger" : "neutral"}>
                      {ENVIRONMENT_KIND_LABELS[env.kind]}
                    </Badge>
                  </Td>
                  <Td>{env.isProduction ? "Yes" : "No"}</Td>
                  <Td>{env.requireRole ?? "—"}</Td>
                  <Td className="whitespace-nowrap">{formatDate(env.createdAt)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </div>
  );
}

function DetailCard({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Card className="p-4">
      <p className="text-xs font-medium uppercase tracking-wide text-slate-400 dark:text-slate-500">
        {label}
      </p>
      <p className="mt-1 text-sm text-slate-700 dark:text-slate-300">{children}</p>
    </Card>
  );
}

function EditProjectForm({
  project,
  onSaved,
  onCancel,
}: {
  project: ProjectDTO;
  onSaved: (project: ProjectDTO) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description ?? "");
  const [appType, setAppType] = useState(project.appType ?? "");
  const [department, setDepartment] = useState(project.department ?? "");
  const [techStack, setTechStack] = useState(project.techStack.join(", "));
  const [repositoryUrl, setRepositoryUrl] = useState(project.repositoryUrl ?? "");
  const [criticality, setCriticality] = useState(project.criticality);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const updated = await apiFetch<ProjectDTO>(`/projects/${project.id}`, {
        method: "PATCH",
        body: JSON.stringify({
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
      onSaved(updated);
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
          <Label>Criticality</Label>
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
        <div className="sm:col-span-2">
          <Label>Description</Label>
          <Textarea value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        <div>
          <Label>Application type</Label>
          <Input value={appType} onChange={(e) => setAppType(e.target.value)} />
        </div>
        <div>
          <Label>Department</Label>
          <Input value={department} onChange={(e) => setDepartment(e.target.value)} />
        </div>
        <div>
          <Label>Tech stack (comma-separated)</Label>
          <Input value={techStack} onChange={(e) => setTechStack(e.target.value)} />
        </div>
        <div>
          <Label>Repository URL</Label>
          <Input type="url" value={repositoryUrl} onChange={(e) => setRepositoryUrl(e.target.value)} />
        </div>
        <div className="flex items-end gap-2 sm:col-span-2">
          <Button type="submit" disabled={busy}>
            {busy ? "Saving…" : "Save changes"}
          </Button>
          <Button type="button" variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}
