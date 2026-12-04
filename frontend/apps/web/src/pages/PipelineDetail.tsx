import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  addEdge,
  Background,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  useEdgesState,
  useNodesState,
  type Connection,
  type Edge,
  type Node,
  type NodeProps,
  type NodeTypes,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
  ConnectorCategory,
  CONNECTOR_CATEGORY_LABELS,
  IntegrationDTO,
  ListResponse,
  PipelineDTO,
  PipelineDefinitionDTO,
  PipelineStageType,
  PipelineValidationIssue,
  PIPELINE_STAGE_LABELS,
  PIPELINE_STAGE_TYPES,
  SCAN_STAGE_TYPES,
  STAGE_AVAILABILITY,
  STAGE_REQUIRED_CATEGORY,
} from "@premortem/shared";
import { ApiError, apiFetch } from "../lib/api";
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

const TRIGGER_OPTIONS: { type: "MANUAL" | "SCM_PUSH" | "SCM_PR" | "SCHEDULE"; label: string }[] = [
  { type: "MANUAL", label: "Manual run" },
  { type: "SCM_PUSH", label: "On SCM push" },
  { type: "SCM_PR", label: "On pull request" },
  { type: "SCHEDULE", label: "Schedule" },
];

type StageNodeData = Record<string, unknown> & {
  name: string;
  stageType: PipelineStageType;
  provider?: string;
  /** SCM/CI dispatch config: repository full name (owner/repo). */
  repo?: string;
  /** CI dispatch config: workflow id or file name to trigger. */
  workflowId?: string;
  timeoutSeconds?: number;
  retryCount?: number;
  onFailure?: "FAIL_PIPELINE" | "CONTINUE" | "RETRY";
  condition?: string;
};

type StageNode = Node<StageNodeData, "stage">;

function StageNodeComponent({ data, selected }: NodeProps<StageNode>) {
  const unavailable = !STAGE_AVAILABILITY[data.stageType];
  return (
    <div
      className={`w-56 rounded-lg border bg-white px-3 py-2 shadow-sm dark:bg-slate-900 ${
        selected
          ? "border-indigo-500 ring-2 ring-indigo-200 dark:ring-indigo-900"
          : unavailable
            ? "border-dashed border-amber-400"
            : "border-slate-300 dark:border-slate-600"
      }`}
    >
      <Handle type="target" position={Position.Left} className="!h-3 !w-3 !bg-slate-400" />
      <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">{data.name}</p>
      <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
        {PIPELINE_STAGE_LABELS[data.stageType]}
      </p>
      {unavailable && (
        <span className="mt-1 inline-block rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:bg-amber-950 dark:text-amber-300">
          later phase
        </span>
      )}
      {data.provider && (
        <p className="mt-1 truncate text-[10px] text-slate-400 dark:text-slate-500">
          via {data.provider}
        </p>
      )}
      <Handle type="source" position={Position.Right} className="!h-3 !w-3 !bg-slate-400" />
    </div>
  );
}

const nodeTypes = { stage: StageNodeComponent } as unknown as NodeTypes;

/** Validate a definition locally so the canvas can hint at problems early. */
async function previewValidate(
  definition: PipelineDefinitionDTO,
): Promise<{ valid: boolean; issues: PipelineValidationIssue[] }> {
  return apiFetch("/pipelines/validate", {
    method: "POST",
    body: JSON.stringify({ definition }),
  });
}

export function PipelineDetail() {
  const { pipelineId } = useParams<{ pipelineId: string }>();
  const navigate = useNavigate();
  const { hasPermission } = useAuth();
  const canWrite = hasPermission("pipeline:write");

  const [pipeline, setPipeline] = useState<PipelineDTO | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [issues, setIssues] = useState<PipelineValidationIssue[]>([]);
  const [integrations, setIntegrations] = useState<IntegrationDTO[]>([]);
  const [versions, setVersions] = useState<{ version: number; publishedAt: string }[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [nodes, setNodes, onNodesChangeRaw] = useNodesState<StageNode>([]);
  const [edges, setEdges, onEdgesChangeRaw] = useEdgesState<Edge>([]);

  const addedCounter = useRef(0);

  const applyDefinition = useCallback(
    (dto: PipelineDTO) => {
      setPipeline(dto);
      setNodes(
        dto.definition.stages.map((stage, index) => ({
          id: stage.id,
          type: "stage",
          position: { x: 40 + (index % 3) * 260, y: 40 + Math.floor(index / 3) * 150 },
          data: {
            name: stage.name,
            stageType: stage.type,
            provider: stage.provider,
            repo: typeof stage.config.repo === "string" ? stage.config.repo : undefined,
            workflowId:
              typeof stage.config.workflowId === "string" ? stage.config.workflowId : undefined,
            timeoutSeconds: stage.timeoutSeconds,
            retryCount: stage.retryCount,
            onFailure: stage.onFailure,
            condition: stage.condition,
          },
        })),
      );
      setEdges(
        dto.definition.connections.map((connection) => ({
          id: `e-${connection.from}-${connection.to}`,
          source: connection.from,
          target: connection.to,
          markerEnd: { type: MarkerType.ArrowClosed },
        })),
      );
    },
    [setNodes, setEdges],
  );

  const load = useCallback(async () => {
    try {
      if (!pipelineId) return;
      const [dto, integrationList, versionList] = await Promise.all([
        apiFetch<PipelineDTO>(`/pipelines/${pipelineId}`),
        apiFetch<ListResponse<IntegrationDTO>>("/integrations?page=1&pageSize=100"),
        apiFetch<ListResponse<{ version: number; publishedAt: string }>>(
          `/pipelines/${pipelineId}/versions?page=1&pageSize=100`,
        ),
      ]);
      setIntegrations(integrationList.items);
      setVersions(versionList.items);
      applyDefinition(dto);
      setLoadError(null);
    } catch (err) {
      setLoadError(errorMessage(err));
    }
  }, [pipelineId, applyDefinition]);

  useEffect(() => {
    void load();
  }, [load]);

  const onNodesChange = useCallback(
    (changes: Parameters<typeof onNodesChangeRaw>[0]) => {
      const removed = changes.getByType("remove").map((change) => change.id);
      if (removed.length > 0) {
        setEdges((current) =>
          current.filter(
            (edge) => !removed.includes(edge.source) && !removed.includes(edge.target),
          ),
        );
        setSelectedId((current) => (current && removed.includes(current) ? null : current));
      }
      onNodesChangeRaw(changes);
      setDirty(true);
    },
    [onNodesChangeRaw, setEdges],
  );

  const onEdgesChange = useCallback(
    (changes: Parameters<typeof onEdgesChangeRaw>[0]) => {
      onEdgesChangeRaw(changes);
      setDirty(true);
    },
    [onEdgesChangeRaw],
  );

  const onConnect = useCallback(
    (connection: Connection) => {
      setEdges((current) => {
        if (
          current.some(
            (edge) => edge.source === connection.source && edge.target === connection.target,
          )
        ) {
          return current;
        }
        return addEdge({ ...connection, markerEnd: { type: MarkerType.ArrowClosed } }, current);
      });
      setDirty(true);
    },
    [setEdges],
  );

  const serialize = useCallback((): PipelineDefinitionDTO => {
    return {
      stages: nodes.map((node) => ({
        id: node.id,
        name: node.data.name,
        type: node.data.stageType,
        provider: node.data.provider,
        config: {
          ...(node.data.repo ? { repo: node.data.repo } : {}),
          ...(node.data.workflowId ? { workflowId: node.data.workflowId } : {}),
        },
        timeoutSeconds: node.data.timeoutSeconds,
        retryCount: node.data.retryCount,
        onFailure: node.data.onFailure,
        condition: node.data.condition,
      })),
      connections: edges.map((edge) => ({ from: edge.source, to: edge.target })),
    };
  }, [nodes, edges]);

  const addStage = useCallback(
    (stageType: PipelineStageType) => {
      addedCounter.current += 1;
      const id = `stage-${addedCounter.current}-${Date.now().toString(36)}`;
      const offset = nodes.length;
      const node: StageNode = {
        id,
        type: "stage",
        position: { x: 40 + (offset % 3) * 260, y: 40 + Math.floor(offset / 3) * 150 },
        data: { name: PIPELINE_STAGE_LABELS[stageType], stageType },
      };
      setNodes((current) => [...current, node]);
      setSelectedId(id);
      setDirty(true);
    },
    [nodes.length, setNodes],
  );

  const updateStage = useCallback(
    (id: string, patch: Partial<StageNodeData>) => {
      setNodes((current) =>
        current.map((node) =>
          node.id === id ? { ...node, data: { ...node.data, ...patch } } : node,
        ),
      );
      setDirty(true);
    },
    [setNodes],
  );

  const saveDefinition = useCallback(async (): Promise<PipelineDTO | null> => {
    if (!pipelineId) return null;
    setBusy(true);
    try {
      const dto = await apiFetch<PipelineDTO>(`/pipelines/${pipelineId}`, {
        method: "PATCH",
        body: JSON.stringify({ definition: serialize() }),
      });
      applyDefinition(dto);
      setDirty(false);
      return dto;
    } catch (err) {
      setNotice({ kind: "error", text: errorMessage(err) });
      return null;
    } finally {
      setBusy(false);
    }
  }, [pipelineId, serialize, applyDefinition]);

  const saveMeta = async (patch: { name: string; description?: string; triggers: PipelineDTO["triggers"] }) => {
    if (!pipelineId) return;
    try {
      const dto = await apiFetch<PipelineDTO>(`/pipelines/${pipelineId}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      setPipeline(dto);
      setNotice({ kind: "success", text: "Pipeline details saved." });
    } catch (err) {
      setNotice({ kind: "error", text: errorMessage(err) });
    }
  };

  const validate = async () => {
    setNotice(null);
    try {
      const result = await previewValidate(serialize());
      setIssues(result.issues);
      setNotice({
        kind: result.valid ? "success" : "error",
        text: result.valid
          ? "Definition is valid."
          : `${result.issues.length} problem(s) found — fix them before publishing.`,
      });
    } catch (err) {
      setNotice({ kind: "error", text: errorMessage(err) });
    }
  };

  const publish = async () => {
    if (!pipelineId) return;
    setNotice(null);
    setBusy(true);
    try {
      const saved = await saveDefinition();
      if (!saved) return;
      const published = await apiFetch<PipelineDTO>(`/pipelines/${pipelineId}/publish`, {
        method: "POST",
      });
      applyDefinition(published);
      setDirty(false);
      setNotice({
        kind: "success",
        text: `Published as version ${published.version}.`,
      });
      void load();
    } catch (err) {
      const issueDetails = (err instanceof ApiError ? err.details : undefined) as
        | { issues?: unknown }
        | undefined;
      if (err instanceof ApiError && Array.isArray(issueDetails?.issues)) {
        setIssues(issueDetails.issues as PipelineValidationIssue[]);
        setNotice({
          kind: "error",
          text: "Publishing rejected — the definition is not executable. See the issues below.",
        });
      } else {
        setNotice({ kind: "error", text: errorMessage(err) });
      }
    } finally {
      setBusy(false);
    }
  };

  const duplicate = async () => {
    if (!pipelineId) return;
    try {
      const copy = await apiFetch<PipelineDTO>(`/pipelines/${pipelineId}/duplicate`, {
        method: "POST",
      });
      navigate(`/pipelines/${copy.id}`);
    } catch (err) {
      setNotice({ kind: "error", text: errorMessage(err) });
    }
  };

  const archive = async () => {
    if (!pipeline || !window.confirm(`Archive “${pipeline.name}”? It can no longer be edited or published.`)) {
      return;
    }
    try {
      await apiFetch(`/pipelines/${pipeline.id}/archive`, { method: "POST" });
      navigate("/pipelines");
    } catch (err) {
      setNotice({ kind: "error", text: errorMessage(err) });
    }
  };

  const remove = async () => {
    if (!pipeline || !window.confirm(`Delete “${pipeline.name}” permanently?`)) return;
    try {
      await apiFetch<void>(`/pipelines/${pipeline.id}`, { method: "DELETE" });
      navigate("/pipelines");
    } catch (err) {
      setNotice({ kind: "error", text: errorMessage(err) });
    }
  };

  const selectedNode = useMemo(
    () => nodes.find((node) => node.id === selectedId) ?? null,
    [nodes, selectedId],
  );

  /** Enabled integrations whose category matches what a stage type requires. */
  const providersFor = (stageType: PipelineStageType): IntegrationDTO[] => {
    const required = STAGE_REQUIRED_CATEGORY[stageType];
    return integrations.filter(
      (integration) =>
        integration.enabled &&
        integration.status !== "DISABLED" &&
        (required === undefined || integration.category === required),
    );
  };

  const archived = pipeline?.status === "ARCHIVED";

  if (loadError) {
    return (
      <div>
        <Alert kind="error">{loadError}</Alert>
        <Link to="/pipelines" className="text-sm font-medium text-indigo-600 dark:text-indigo-400">
          Back to pipelines
        </Link>
      </div>
    );
  }

  if (!pipeline) {
    return <Spinner />;
  }

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link
            to="/pipelines"
            className="text-sm font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400"
          >
            ← Pipelines
          </Link>
          <h1 className="text-2xl font-semibold text-slate-900 dark:text-slate-100">
            {pipeline.name}
          </h1>
          <Badge tone={STATUS_TONES[pipeline.status]}>{STATUS_LABELS[pipeline.status]}</Badge>
          {pipeline.version > 0 && <Badge tone="neutral">v{pipeline.version}</Badge>}
          {dirty && (
            <Badge tone="warning">
              unsaved changes
            </Badge>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link to={`/pipelines/${pipelineId}/runs`}>
            <Button variant="secondary">Runs</Button>
          </Link>
          {canWrite && !archived && (
            <>
              <Button variant="secondary" disabled={busy} onClick={() => void validate()}>
                Validate
              </Button>
              <Button variant="secondary" disabled={busy || !dirty} onClick={() => void saveDefinition()}>
                Save
              </Button>
              <Button disabled={busy} onClick={() => void publish()}>
                Publish
              </Button>
              <Button variant="secondary" onClick={() => void duplicate()}>
                Duplicate
              </Button>
              <Button variant="danger" onClick={() => void archive()}>
                Archive
              </Button>
            </>
          )}
          {canWrite && archived && (
            <Button variant="danger" onClick={() => void remove()}>
              Delete
            </Button>
          )}
        </div>
      </div>

      {notice && <Alert kind={notice.kind}>{notice.text}</Alert>}
      {issues.length > 0 && (
        <Alert kind="error">
          <ul className="list-disc space-y-1 pl-4">
            {issues.map((issue, index) => (
              <li key={`${issue.code}-${index}`}>
                <span className="font-medium">{issue.code}</span> — {issue.message}{" "}
                <span className="text-xs opacity-75">({issue.path})</span>
              </li>
            ))}
          </ul>
        </Alert>
      )}

      {archived && (
        <Alert kind="error">
          This pipeline is archived: editing and publishing are disabled. Duplicate it to start a
          new draft.
        </Alert>
      )}

      <div className="mt-4 flex gap-4">
        {/* Stage palette */}
        <Card className="w-52 shrink-0 self-start p-3">
          <h2 className="px-1 pb-2 text-xs font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500">
            Stage types
          </h2>
          <div className="space-y-1">
            {PIPELINE_STAGE_TYPES.map((stageType) => {
              const available = STAGE_AVAILABILITY[stageType];
              return (
                <button
                  key={stageType}
                  type="button"
                  disabled={archived}
                  onClick={() => addStage(stageType)}
                  className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-sm disabled:opacity-50 ${
                    available
                      ? "text-slate-700 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-800"
                      : "text-slate-400 dark:text-slate-500"
                  }`}
                  title={
                    available
                      ? "Add this stage to the canvas"
                      : "No execution backend in Phase 2 — cannot be published yet"
                  }
                >
                  <span>{PIPELINE_STAGE_LABELS[stageType]}</span>
                  {!available && (
                    <span className="rounded bg-amber-100 px-1 py-0.5 text-[9px] font-medium text-amber-700 dark:bg-amber-950 dark:text-amber-300">
                      later
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </Card>

        {/* Canvas */}
        <Card className="min-w-0 flex-1 overflow-hidden">
          <div className="h-[620px]">
            <ReactFlow<StageNode, Edge>
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onConnect={onConnect}
              onNodeClick={(_event, node) => setSelectedId(node.id)}
              onPaneClick={() => setSelectedId(null)}
              fitView
              deleteKeyCode={canWrite && !archived ? ["Backspace", "Delete"] : null}
              nodesConnectable={canWrite && !archived}
              nodesDraggable={canWrite && !archived}
            >
              <Background />
              <Controls />
            </ReactFlow>
          </div>
        </Card>

        {/* Inspector */}
        <Card className="w-80 shrink-0 self-start p-4">
          {selectedNode ? (
            <StageInspector
              node={selectedNode}
              providers={providersFor(selectedNode.data.stageType)}
              readOnly={!canWrite || archived}
              onChange={(patch) => updateStage(selectedNode.id, patch)}
            />
          ) : (
            <PipelineInspector
              pipeline={pipeline}
              versions={versions}
              readOnly={!canWrite || archived}
              onSave={saveMeta}
            />
          )}
        </Card>
      </div>
    </div>
  );
}

function StageInspector({
  node,
  providers,
  readOnly,
  onChange,
}: {
  node: StageNode;
  providers: IntegrationDTO[];
  readOnly: boolean;
  onChange: (patch: Partial<StageNodeData>) => void;
}) {
  const data = node.data;
  const unavailable = !STAGE_AVAILABILITY[data.stageType];
  const requiredCategory = STAGE_REQUIRED_CATEGORY[data.stageType];
  const isScanStage = SCAN_STAGE_TYPES.includes(data.stageType);
  // The DEPLOYMENT stage is the platform's security release gate (B6): no CD
  // connector performs it, so a provider is optional like scan stages.
  const isDeploymentStage = data.stageType === "DEPLOYMENT";

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          {PIPELINE_STAGE_LABELS[data.stageType]}
        </h2>
        {unavailable && (
          <Badge tone="warning">later phase</Badge>
        )}
      </div>

      <div>
        <Label>Stage name</Label>
        <Input
          value={data.name}
          disabled={readOnly}
          onChange={(event) => onChange({ name: event.target.value })}
        />
      </div>

      <div>
        <Label>
          Provider{requiredCategory ? ` (${CONNECTOR_CATEGORY_LABELS[requiredCategory]})` : ""}
        </Label>
        {(requiredCategory === "NOTIFICATIONS" || isScanStage || isDeploymentStage) && (
          <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">
            {isDeploymentStage
              ? "Optional — the DEPLOYMENT stage is the platform's security release gate."
              : isScanStage
                ? "Optional — scan stages run on the platform's isolated scan workers."
                : "Optional — notification stages fall back to platform status events."}
          </p>
        )}
        <Select
          value={data.provider ?? ""}
          disabled={readOnly}
          onChange={(event) => onChange({ provider: event.target.value || undefined })}
        >
          <option value="">— none —</option>
          {providers.map((provider) => (
            <option key={provider.id} value={provider.connectorId}>
              {provider.name} ({provider.connectorId})
            </option>
          ))}
        </Select>
        {requiredCategory &&
          requiredCategory !== "NOTIFICATIONS" &&
          !isScanStage &&
          !isDeploymentStage &&
          providers.length === 0 && (
            <p className="mt-1 text-xs text-amber-600 dark:text-amber-400">
              No enabled {requiredCategory} integrations yet — add one in Integrations before
              publishing.
            </p>
          )}
      </div>

      {(requiredCategory === "SCM" ||
        requiredCategory === "CI" ||
        isScanStage ||
        isDeploymentStage) && (
        <div>
          <Label>Repository (owner/repo)</Label>
          <Input
            value={data.repo ?? ""}
            disabled={readOnly}
            placeholder="hemas/payments"
            onChange={(event) => onChange({ repo: event.target.value || undefined })}
          />
          <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">
            {isDeploymentStage
              ? "Required — the release gate evaluates security policies against this repository's scan evidence."
              : isScanStage
                ? "Cloned and scanned by the platform's isolated scan workers."
                : requiredCategory === "SCM"
                  ? "Verified against the provider at run time."
                  : "Repository whose Actions workflow executes this stage."}
          </p>
        </div>
      )}

      {isDeploymentStage && (
        <div className="rounded-md bg-slate-50 p-3 text-xs leading-relaxed text-slate-600 dark:bg-slate-800 dark:text-slate-300">
          The DEPLOYMENT stage is the platform's security release gate. At run time every
          applicable security policy is evaluated server-side against real scan evidence: a BLOCK
          or missing evidence fails the stage and downstream stages are skipped. The gate itself
          never performs or claims a deployment.
        </div>
      )}

      {requiredCategory === "CI" && (
        <div>
          <Label>Workflow ID / file name</Label>
          <Input
            value={data.workflowId ?? ""}
            disabled={readOnly}
            placeholder="ci.yml or numeric workflow id"
            onChange={(event) => onChange({ workflowId: event.target.value || undefined })}
          />
          <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">
            Dispatched via workflow_dispatch at run time — must be a dispatchable workflow.
          </p>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label>Timeout (s)</Label>
          <Input
            type="number"
            min={10}
            max={7200}
            value={data.timeoutSeconds ?? ""}
            disabled={readOnly}
            onChange={(event) =>
              onChange({
                timeoutSeconds: event.target.value ? Number(event.target.value) : undefined,
              })
            }
          />
        </div>
        <div>
          <Label>Retries</Label>
          <Input
            type="number"
            min={0}
            max={5}
            value={data.retryCount ?? ""}
            disabled={readOnly}
            onChange={(event) =>
              onChange({
                retryCount: event.target.value ? Number(event.target.value) : undefined,
              })
            }
          />
        </div>
      </div>

      <div>
        <Label>On failure</Label>
        <Select
          value={data.onFailure ?? "FAIL_PIPELINE"}
          disabled={readOnly}
          onChange={(event) =>
            onChange({ onFailure: event.target.value as StageNodeData["onFailure"] })
          }
        >
          <option value="FAIL_PIPELINE">Fail the pipeline</option>
          <option value="CONTINUE">Continue</option>
          <option value="RETRY">Retry stage</option>
        </Select>
      </div>

      <div>
        <Label>Run condition</Label>
        <Input
          value={data.condition ?? ""}
          disabled={readOnly}
          placeholder="Optional"
          onChange={(event) => onChange({ condition: event.target.value || undefined })}
        />
        <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">
          Expression evaluated by the execution engine (e.g. success of previous stage).
        </p>
      </div>
    </div>
  );
}

function PipelineInspector({
  pipeline,
  versions,
  readOnly,
  onSave,
}: {
  pipeline: PipelineDTO;
  versions: { version: number; publishedAt: string }[];
  readOnly: boolean;
  onSave: (patch: {
    name: string;
    description?: string;
    triggers: PipelineDTO["triggers"];
  }) => Promise<void>;
}) {
  const [name, setName] = useState(pipeline.name);
  const [description, setDescription] = useState(pipeline.description ?? "");
  const [triggers, setTriggers] = useState<string[]>(
    pipeline.triggers.length > 0 ? pipeline.triggers.map((t) => t.type) : ["MANUAL"],
  );

  const toggleTrigger = (type: string) => {
    setTriggers((current) => {
      if (type === "MANUAL") return current.includes("MANUAL") ? [] : ["MANUAL"];
      return current.includes(type)
        ? current.filter((t) => t !== type)
        : [...current, type];
    });
  };

  const metaChanged =
    name !== pipeline.name ||
    description !== (pipeline.description ?? "") ||
    JSON.stringify([...triggers].sort()) !==
      JSON.stringify([...(pipeline.triggers.length > 0 ? pipeline.triggers.map((t) => t.type) : ["MANUAL"])].sort());

  return (
    <div className="space-y-4">
      <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Pipeline</h2>

      <div>
        <Label>Name</Label>
        <Input value={name} disabled={readOnly} onChange={(event) => setName(event.target.value)} />
      </div>

      <div>
        <Label>Description</Label>
        <Textarea
          rows={2}
          value={description}
          disabled={readOnly}
          onChange={(event) => setDescription(event.target.value)}
        />
      </div>

      <div>
        <Label>Triggers</Label>
        <div className="mt-1 space-y-1">
          {TRIGGER_OPTIONS.map((option) => (
            <label key={option.type} className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
              <input
                type="checkbox"
                disabled={readOnly}
                checked={triggers.includes(option.type)}
                onChange={() => toggleTrigger(option.type)}
              />
              {option.label}
            </label>
          ))}
        </div>
        <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">
          Trigger-driven runs arrive with the execution backend; manual runs are always available
          once published.
        </p>
      </div>

      {!readOnly && metaChanged && (
        <Button
          onClick={() =>
            void onSave({
              name,
              description: description || undefined,
              triggers: triggers.map((t) => ({ type: t }) as PipelineDTO["triggers"][number]),
            })
          }
        >
          Save details
        </Button>
      )}

      <div className="border-t border-slate-200 pt-4 dark:border-slate-800">
        <h3 className="pb-2 text-xs font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500">
          Version history
        </h3>
        {versions.length === 0 ? (
          <p className="text-xs text-slate-400 dark:text-slate-500">
            Never published — the first publish creates version 1 with an immutable snapshot.
          </p>
        ) : (
          <ul className="space-y-1 text-sm">
            {versions.map((version) => (
              <li
                key={version.version}
                className="flex items-center justify-between text-slate-600 dark:text-slate-300"
              >
                <span className="font-medium">v{version.version}</span>
                <span className="text-xs text-slate-400 dark:text-slate-500">
                  {formatDate(version.publishedAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-xs text-slate-400 dark:text-slate-500">
          Created {formatDate(pipeline.createdAt)}
        </p>
      </div>
    </div>
  );
}
