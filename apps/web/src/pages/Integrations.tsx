import { FormEvent, useCallback, useEffect, useState } from "react";
import {
  CONNECTOR_CATEGORY_LABELS,
  CONNECTOR_CATEGORIES,
  ConnectorCatalogEntryDTO,
  ConnectorCategory,
  IntegrationDTO,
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

const PAGE_SIZE = 25;

const STATUS_LABELS: Record<IntegrationDTO["status"], string> = {
  NOT_CONFIGURED: "Not configured",
  CONNECTED: "Connected",
  CONFIGURATION_ERROR: "Configuration error",
  DISABLED: "Disabled",
};

const STATUS_TONES: Record<IntegrationDTO["status"], "neutral" | "success" | "danger" | "warning"> = {
  NOT_CONFIGURED: "neutral",
  CONNECTED: "success",
  CONFIGURATION_ERROR: "danger",
  DISABLED: "warning",
};

export function Integrations() {
  const { hasPermission } = useAuth();
  const canWrite = hasPermission("integration:write");

  const [catalog, setCatalog] = useState<ConnectorCatalogEntryDTO[] | null>(null);
  const [data, setData] = useState<ListResponse<IntegrationDTO> | null>(null);
  const [category, setCategory] = useState<"" | ConnectorCategory>("");
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [preselect, setPreselect] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
      if (category) params.set("category", category);
      const [catalogResult, listResult] = await Promise.all([
        apiFetch<{ items: ConnectorCatalogEntryDTO[] }>("/integrations/catalog"),
        apiFetch<ListResponse<IntegrationDTO>>(`/integrations?${params}`),
      ]);
      setCatalog(catalogResult.items);
      setData(listResult);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [category, page]);

  useEffect(() => {
    void load();
  }, [load]);

  const testConnection = async (integration: IntegrationDTO) => {
    setNotice(null);
    try {
      const result = await apiFetch<{ ok: boolean; message: string }>(
        `/integrations/${integration.id}/test`,
        { method: "POST" },
      );
      setNotice({
        kind: result.ok ? "success" : "error",
        text: `${integration.name}: ${result.message}`,
      });
      void load();
    } catch (err) {
      setNotice({ kind: "error", text: errorMessage(err) });
    }
  };

  const toggleEnabled = async (integration: IntegrationDTO) => {
    try {
      await apiFetch(`/integrations/${integration.id}/enabled`, {
        method: "POST",
        body: JSON.stringify({ enabled: !integration.enabled }),
      });
      void load();
    } catch (err) {
      setNotice({ kind: "error", text: errorMessage(err) });
    }
  };

  const remove = async (integration: IntegrationDTO) => {
    if (
      !window.confirm(
        `Remove integration “${integration.name}”? Stored credentials will be deleted with it.`,
      )
    ) {
      return;
    }
    try {
      await apiFetch<void>(`/integrations/${integration.id}`, { method: "DELETE" });
      void load();
    } catch (err) {
      setNotice({ kind: "error", text: errorMessage(err) });
    }
  };

  const totalPages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  return (
    <div>
      <PageHeader
        title="Integrations"
        description="Connect source control and CI providers. Credentials are encrypted at rest and never returned to this interface."
        actions={
          canWrite ? (
            <Button onClick={() => setShowForm((v) => !v)}>
              {showForm ? "Cancel" : "Add integration"}
            </Button>
          ) : undefined
        }
      />

      {showForm && canWrite && catalog && (
        <AddIntegrationForm
          catalog={catalog}
          initialConnectorId={preselect ?? undefined}
          onCreated={(integration) => {
            setShowForm(false);
            setNotice({
              kind: "success",
              text: `Integration “${integration.name}” added. Run a connection test to validate the credentials.`,
            });
            void load();
          }}
        />
      )}

      {error && <Alert kind="error">{error}</Alert>}
      {notice && <Alert kind={notice.kind === "success" ? "success" : "error"}>{notice.text}</Alert>}

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Select
          className="max-w-56"
          value={category}
          onChange={(e) => {
            setCategory(e.target.value as "" | ConnectorCategory);
            setPage(1);
          }}
        >
          <option value="">All categories</option>
          {CONNECTOR_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {CONNECTOR_CATEGORY_LABELS[c]}
            </option>
          ))}
        </Select>
      </div>

      <Card>
        {!data ? (
          <Spinner />
        ) : data.items.length === 0 ? (
          <EmptyState
            title="No integrations configured"
            hint="Browse the catalog below and add your first connector."
          />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Name</Th>
                <Th>Connector</Th>
                <Th>Category</Th>
                <Th>Status</Th>
                <Th>Last check</Th>
                <Th>Capabilities</Th>
                <Th>Updated</Th>
                <Th />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {data.items.map((integration) => (
                <tr key={integration.id}>
                  <Td className="font-medium text-slate-900 dark:text-slate-100">
                    {integration.name}
                  </Td>
                  <Td>{integration.connectorName}</Td>
                  <Td>{CONNECTOR_CATEGORY_LABELS[integration.category]}</Td>
                  <Td>
                    <Badge tone={STATUS_TONES[integration.status]}>
                      {STATUS_LABELS[integration.status]}
                    </Badge>
                  </Td>
                  <Td className="max-w-64">
                    {integration.lastTest ? (
                      <span
                        className={integration.lastTest.ok ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400"}
                      >
                        {integration.lastTest.message} · {formatDate(integration.lastTest.testedAt)}
                      </span>
                    ) : integration.lastError ? (
                      <span className="text-red-600 dark:text-red-400">{integration.lastError}</span>
                    ) : (
                      <span className="text-slate-400 dark:text-slate-500">Not tested</span>
                    )}
                  </Td>
                  <Td className="max-w-56">
                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      {integration.capabilities.length} capabilities
                      {integration.credentialsConfigured ? " · credentials stored" : " · no credentials"}
                    </span>
                  </Td>
                  <Td className="whitespace-nowrap">{formatDate(integration.updatedAt)}</Td>
                  <Td className="whitespace-nowrap text-right">
                    <Button variant="ghost" onClick={() => void testConnection(integration)}>
                      Test
                    </Button>
                    {canWrite && (
                      <>
                        <Button variant="ghost" onClick={() => void toggleEnabled(integration)}>
                          {integration.enabled ? "Disable" : "Enable"}
                        </Button>
                        <Button variant="ghost" onClick={() => void remove(integration)}>
                          Remove
                        </Button>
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

      <h2 className="mb-4 mt-8 text-lg font-semibold text-slate-900 dark:text-slate-100">
        Connector catalog
      </h2>
      {!catalog ? (
        <Spinner />
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {catalog.map((entry) => (
            <Card key={entry.id} className="p-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {entry.name}
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                    v{entry.version} · {CONNECTOR_CATEGORY_LABELS[entry.category]}
                  </p>
                </div>
                {canWrite && (
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setPreselect(entry.id);
                      setShowForm(true);
                    }}
                  >
                    Add
                  </Button>
                )}
              </div>
              <p className="mt-3 text-sm text-slate-600 dark:text-slate-300">{entry.description}</p>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {entry.capabilities.map((capability) => (
                  <span
                    key={capability}
                    className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-400"
                  >
                    {capability}
                  </span>
                ))}
              </div>
              {entry.credentialFields.length > 0 && (
                <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
                  Credentials: {entry.credentialFields.map((f) => f.label).join(", ")} — encrypted at
                  rest, never displayed again.
                </p>
              )}
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

/** Add/edit form driven by the selected catalog entry's field definitions. */
function AddIntegrationForm({
  catalog,
  initialConnectorId,
  onCreated,
}: {
  catalog: ConnectorCatalogEntryDTO[];
  initialConnectorId?: string;
  onCreated: (integration: IntegrationDTO) => void;
}) {
  const [connectorId, setConnectorId] = useState(initialConnectorId ?? catalog[0]?.id ?? "");
  const [name, setName] = useState("");
  const [config, setConfig] = useState<Record<string, string>>({});
  const [credentials, setCredentials] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const entry = catalog.find((c) => c.id === connectorId);

  useEffect(() => {
    if (initialConnectorId) {
      setConnectorId(initialConnectorId);
      setConfig({});
      setCredentials({});
      setName("");
    }
  }, [initialConnectorId]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const created = await apiFetch<IntegrationDTO>("/integrations", {
        method: "POST",
        body: JSON.stringify({
          connectorId,
          name,
          config,
          credentials,
        }),
      });
      onCreated(created);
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
          <Label>Connector</Label>
          <Select
            required
            value={connectorId}
            onChange={(e) => {
              setConnectorId(e.target.value);
              setConfig({});
              setCredentials({});
            }}
          >
            {catalog.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} — {CONNECTOR_CATEGORY_LABELS[c.category]}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label>Integration name</Label>
          <Input
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Hemas GitHub"
          />
        </div>

        {entry?.configFields.map((field) => (
          <div key={field.key}>
            <Label>
              {field.label}
              {field.required ? " *" : ""}
            </Label>
            {field.type === "select" ? (
              <Select
                value={config[field.key] ?? ""}
                onChange={(e) => setConfig((c) => ({ ...c, [field.key]: e.target.value }))}
              >
                <option value="">—</option>
                {field.options?.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </Select>
            ) : (
              <Input
                type={field.type === "url" ? "url" : field.type === "number" ? "number" : "text"}
                value={config[field.key] ?? ""}
                placeholder={field.placeholder}
                onChange={(e) => setConfig((c) => ({ ...c, [field.key]: e.target.value }))}
              />
            )}
            {field.help && (
              <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">{field.help}</p>
            )}
          </div>
        ))}

        {entry?.credentialFields.map((field) => (
          <div key={field.key}>
            <Label>
              {field.label}
              {field.required ? " *" : ""}
            </Label>
            <Input
              type="password"
              autoComplete="off"
              value={credentials[field.key] ?? ""}
              onChange={(e) => setCredentials((c) => ({ ...c, [field.key]: e.target.value }))}
            />
            {field.help && (
              <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">{field.help}</p>
            )}
          </div>
        ))}

        <div className="flex items-end sm:col-span-2">
          <Button type="submit" disabled={busy || !connectorId || !name}>
            {busy ? "Creating…" : "Create integration"}
          </Button>
        </div>
        <p className="text-xs text-slate-400 dark:text-slate-500 sm:col-span-2">
          Credentials are encrypted with AES-256-GCM before storage and can never be read back —
          you can only replace them. Use a least-privilege token or GitHub App.
        </p>
      </form>
    </Card>
  );
}
