import { FormEvent, useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  ListResponse,
  PipelineDefinitionDTO,
  PipelineDTO,
  PIPELINE_STAGE_LABELS,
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

const STATUS_LABELS: Record<PipelineDTO["status"], string> = {
  DRAFT: "Draft",
  PUBLISHED: "Published",
  ARCHIVED: "Archived",
};

const STATUS_TONES: Record<PipelineDTO["status"], "neutral" | "success" | "warning"> = {
  DRAFT: "neutral",
  PUBLISHED: "success",
  ARCHIVED: "warning",
};

/** Starter definitions offered when creating a pipeline (spec Task 4: templates). */
const TEMPLATES: { id: string; name: string; description: string; definition: PipelineDefinitionDTO }[] = [
  {
    id: "ci",
    name: "CI — checkout, build & test",
    description: "Checkout from your SCM, then build and unit test on your CI provider.",
    definition: {
      stages: [
        { id: "checkout", name: "Checkout source", type: "SCM_CHECKOUT", config: {} },
        { id: "build", name: "Build", type: "BUILD", config: {} },
        { id: "unit-test", name: "Unit tests", type: "UNIT_TEST", config: {} },
      ],
      connections: [
        { from: "checkout", to: "build" },
        { from: "build", to: "unit-test" },
      ],
    },
  },
  {
    id: "deploy",
    name: "Build & deploy",
    description: "Build on CI, then run a deployment stage.",
    definition: {
      stages: [
        { id: "build", name: "Build", type: "BUILD", config: {} },
        { id: "deploy", name: "Deploy", type: "DEPLOYMENT", config: {} },
      ],
      connections: [{ from: "build", to: "deploy" }],
    },
  },
  {
    id: "notify",
    name: "Notification",
    description: "A single notification stage — useful as a starting point.",
    definition: {
      stages: [{ id: "notify", name: "Notify team", type: "NOTIFICATION", config: {} }],
      connections: [],
    },
  },
];

export function Pipelines() {
  const { hasPermission } = useAuth();
  const canWrite = hasPermission("pipeline:write");

  const [data, setData] = useState<ListResponse<PipelineDTO> | null>(null);
  const [status, setStatus] = useState<"" | PipelineDTO["status"]>("");
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [notice, setNotice] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
      if (status) params.set("status", status);
      setData(await apiFetch<ListResponse<PipelineDTO>>(`/pipelines?${params}`));
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [status, page]);

  useEffect(() => {
    void load();
  }, [load]);

  const totalPages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  const duplicate = async (pipeline: PipelineDTO) => {
    try {
      await apiFetch(`/pipelines/${pipeline.id}/duplicate`, { method: "POST" });
      setNotice({ kind: "success", text: `“${pipeline.name}” duplicated as a new draft.` });
      void load();
    } catch (err) {
      setNotice({ kind: "error", text: errorMessage(err) });
    }
  };

  const archive = async (pipeline: PipelineDTO) => {
    if (!window.confirm(`Archive “${pipeline.name}”? Archived pipelines cannot be edited or published.`)) {
      return;
    }
    try {
      await apiFetch(`/pipelines/${pipeline.id}/archive`, { method: "POST" });
      void load();
    } catch (err) {
      setNotice({ kind: "error", text: errorMessage(err) });
    }
  };

  const remove = async (pipeline: PipelineDTO) => {
    if (!window.confirm(`Delete “${pipeline.name}” permanently? Published versions are removed with it.`)) {
      return;
    }
    try {
      await apiFetch<void>(`/pipelines/${pipeline.id}`, { method: "DELETE" });
      void load();
    } catch (err) {
      setNotice({ kind: "error", text: errorMessage(err) });
    }
  };

  return (
    <div>
      <PageHeader
        title="Pipelines"
        description="Design release pipelines visually. Stages execute on your external CI providers — nothing runs inside this application."
        actions={
          canWrite ? (
            <Button onClick={() => setShowForm((v) => !v)}>
              {showForm ? "Cancel" : "New pipeline"}
            </Button>
          ) : undefined
        }
      />

      {showForm && canWrite && (
        <CreatePipelineForm
          onCreated={(pipeline) => {
            setShowForm(false);
            setNotice({
              kind: "success",
              text: `Pipeline “${pipeline.name}” created as a draft. Select a provider for each stage and publish when ready.`,
            });
            void load();
          }}
        />
      )}

      {error && <Alert kind="error">{error}</Alert>}
      {notice && <Alert kind={notice.kind === "success" ? "success" : "error"}>{notice.text}</Alert>}

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Select
          className="max-w-48"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as "" | PipelineDTO["status"]);
            setPage(1);
          }}
        >
          <option value="">All statuses</option>
          <option value="DRAFT">Drafts</option>
          <option value="PUBLISHED">Published</option>
          <option value="ARCHIVED">Archived</option>
        </Select>
      </div>

      <Card>
        {!data ? (
          <Spinner />
        ) : data.items.length === 0 ? (
          <EmptyState
            title="No pipelines yet"
            hint={
              canWrite
                ? "Create a pipeline from a template and wire its stages to your integrations."
                : "Pipelines created by your team will appear here."
            }
          />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Name</Th>
                <Th>Status</Th>
                <Th>Version</Th>
                <Th>Stages</Th>
                <Th>Triggers</Th>
                <Th>Updated</Th>
                <Th />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {data.items.map((pipeline) => (
                <tr key={pipeline.id}>
                  <Td>
                    <Link
                      to={`/pipelines/${pipeline.id}`}
                      className="font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400"
                    >
                      {pipeline.name}
                    </Link>
                    {pipeline.description && (
                      <p className="mt-0.5 text-xs text-slate-400 dark:text-slate-500">
                        {pipeline.description}
                      </p>
                    )}
                  </Td>
                  <Td>
                    <Badge tone={STATUS_TONES[pipeline.status]}>
                      {STATUS_LABELS[pipeline.status]}
                    </Badge>
                  </Td>
                  <Td>
                    {pipeline.version === 0 ? (
                      <span className="text-xs text-slate-400 dark:text-slate-500">never published</span>
                    ) : (
                      `v${pipeline.version}`
                    )}
                  </Td>
                  <Td className="text-sm">
                    {pipeline.definition.stages.length} ·{" "}
                    {pipeline.definition.stages
                      .map((s) => PIPELINE_STAGE_LABELS[s.type])
                      .join(", ")}
                  </Td>
                  <Td className="text-xs text-slate-500 dark:text-slate-400">
                    {pipeline.triggers.length === 0
                      ? "Manual"
                      : pipeline.triggers.map((t) => t.type.replace("_", " ")).join(", ")}
                  </Td>
                  <Td className="whitespace-nowrap">{formatDate(pipeline.updatedAt)}</Td>
                  <Td className="whitespace-nowrap text-right">
                    <Link to={`/pipelines/${pipeline.id}/runs`}>
                      <Button variant="ghost">Runs</Button>
                    </Link>
                    <Link to={`/pipelines/${pipeline.id}`}>
                      <Button variant="ghost">Open</Button>
                    </Link>
                    {canWrite && (
                      <>
                        <Button variant="ghost" onClick={() => void duplicate(pipeline)}>
                          Duplicate
                        </Button>
                        {pipeline.status !== "ARCHIVED" ? (
                          <Button variant="ghost" onClick={() => void archive(pipeline)}>
                            Archive
                          </Button>
                        ) : (
                          <Button variant="ghost" onClick={() => void remove(pipeline)}>
                            Delete
                          </Button>
                        )}
                      </>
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

/** Create form with template-driven starter definitions. */
function CreatePipelineForm({ onCreated }: { onCreated: (pipeline: PipelineDTO) => void }) {
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [templateId, setTemplateId] = useState(TEMPLATES[0].id);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const template = TEMPLATES.find((t) => t.id === templateId) ?? TEMPLATES[0];
      const created = await apiFetch<PipelineDTO>("/pipelines", {
        method: "POST",
        body: JSON.stringify({
          name,
          description: description || undefined,
          definition: template.definition,
          triggers: [{ type: "MANUAL" }],
        }),
      });
      onCreated(created);
      navigate(`/pipelines/${created.id}`);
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
          <Label>Pipeline name</Label>
          <Input
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Payments release"
          />
        </div>
        <div>
          <Label>Template</Label>
          <Select value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
            {TEMPLATES.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </Select>
        </div>
        <div className="sm:col-span-2">
          <Label>Description</Label>
          <Textarea
            rows={2}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="What does this pipeline deliver?"
          />
        </div>
        <div className="flex items-end sm:col-span-2">
          <Button type="submit" disabled={busy || !name}>
            {busy ? "Creating…" : "Create and open the builder"}
          </Button>
        </div>
        <p className="text-xs text-slate-400 dark:text-slate-500 sm:col-span-2">
          Templates create a draft with unassigned providers — select your connected SCM/CI
          integrations per stage in the builder. Stages marked “later phase” cannot be published
          until their execution backends exist.
        </p>
      </form>
    </Card>
  );
}
