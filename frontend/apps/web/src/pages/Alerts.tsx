import { FormEvent, useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  AlertDTO,
  AlertRuleDTO,
  ALERT_OPERATORS,
  ALERT_SEVERITIES,
  ALERT_STATUSES,
  AlertSeverity,
  AlertStatus,
  ListResponse,
  MONITORING_METRICS,
  NOTIFICATION_CHANNELS,
  NotificationDeliveryDTO,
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

type Tab = "rules" | "alerts";

/**
 * Phase 6 Module 6 — alert rules and firing alerts with deduplication,
 * acknowledgment, suppression and notification delivery history.
 */
export function Alerts() {
  const [tab, setTab] = useState<Tab>("alerts");

  return (
    <div>
      <PageHeader
        title="Alerts"
        description="Threshold rules over ingested monitoring data with deduplication, suppression and notification delivery."
      />
      <div className="mb-4 flex gap-2 border-b border-slate-200 dark:border-slate-800">
        {(
          [
            ["alerts", "Firing alerts"],
            ["rules", "Alert rules"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`border-b-2 px-3 py-2 text-sm font-medium ${
              tab === key
                ? "border-indigo-600 text-indigo-700 dark:border-indigo-400 dark:text-indigo-300"
                : "border-transparent text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === "alerts" ? <AlertsView /> : <RulesView />}
    </div>
  );
}

function alertStatusTone(
  status: AlertStatus,
): "neutral" | "success" | "warning" | "danger" | "info" {
  switch (status) {
    case "FIRING":
      return "danger";
    case "ACKNOWLEDGED":
      return "warning";
    case "SUPPRESSED":
      return "neutral";
    case "RESOLVED":
      return "success";
    default:
      return "neutral";
  }
}

function alertSeverityTone(severity: AlertSeverity): "neutral" | "success" | "warning" | "danger" | "info" {
  switch (severity) {
    case "INFO":
      return "info";
    case "WARNING":
      return "warning";
    case "CRITICAL":
      return "danger";
    default:
      return "neutral";
  }
}

function AlertsView() {
  const { hasPermission } = useAuth();
  const canWrite = hasPermission("alert:write");

  const [data, setData] = useState<ListResponse<AlertDTO> | null>(null);
  const [status, setStatus] = useState<"" | AlertStatus>("");
  const [severity, setSeverity] = useState<"" | AlertSeverity>("");
  const [includeResolved, setIncludeResolved] = useState(false);
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);

  const [deliveriesFor, setDeliveriesFor] = useState<AlertDTO | null>(null);

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
      if (status) params.set("status", status);
      if (severity) params.set("severity", severity);
      if (includeResolved) params.set("includeResolved", "true");
      const result = await apiFetch<ListResponse<AlertDTO>>(`/alerts?${params}`);
      setData(result);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [page, status, severity, includeResolved]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (alert: AlertDTO, action: "acknowledge" | "suppress") => {
    try {
      await apiFetch(`/alerts/${alert.id}/${action}`, {
        method: "POST",
        body: JSON.stringify(action === "suppress" ? { durationSeconds: 3600 } : {}),
      });
      void load();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const totalPages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  return (
    <div>
      {deliveriesFor && (
        <DeliveriesPanel alert={deliveriesFor} onClose={() => setDeliveriesFor(null)} />
      )}
      {error && (
        <div className="mb-4">
          <Alert kind="error">{error}</Alert>
        </div>
      )}
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Select
          className="max-w-44"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as "" | AlertStatus);
            setPage(1);
          }}
        >
          <option value="">Active (default)</option>
          {ALERT_STATUSES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </Select>
        <Select
          className="max-w-44"
          value={severity}
          onChange={(e) => {
            setSeverity(e.target.value as "" | AlertSeverity);
            setPage(1);
          }}
        >
          <option value="">All severities</option>
          {ALERT_SEVERITIES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </Select>
        <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300">
          <input
            type="checkbox"
            checked={includeResolved}
            onChange={(e) => {
              setIncludeResolved(e.target.checked);
              setPage(1);
            }}
          />
          Include resolved
        </label>
      </div>

      <Card>
        {!data ? (
          <Spinner />
        ) : data.items.length === 0 ? (
          <EmptyState
            title="No alerts"
            hint="Alerts fire when enabled rules breach their thresholds (worker evaluates periodically)."
          />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Rule</Th>
                <Th>Severity</Th>
                <Th>Status</Th>
                <Th>Summary</Th>
                <Th>First fired</Th>
                <Th>Evaluations</Th>
                <Th>Incident</Th>
                <Th />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {data.items.map((alert) => (
                <tr key={alert.id}>
                  <Td className="font-medium text-slate-900 dark:text-slate-100">
                    {alert.ruleName}
                  </Td>
                  <Td>
                    <Badge tone={alertSeverityTone(alert.severity)}>{alert.severity}</Badge>
                  </Td>
                  <Td>
                    <Badge tone={alertStatusTone(alert.status)}>{alert.status}</Badge>
                  </Td>
                  <Td className="max-w-md">
                    <span className="block truncate">{alert.summary}</span>
                  </Td>
                  <Td className="whitespace-nowrap">{formatDate(alert.firstFiredAt)}</Td>
                  <Td>{alert.evaluationCount}</Td>
                  <Td>
                    {alert.relatedIncidentId ? (
                      <Link
                        to={`/incidents/${alert.relatedIncidentId}`}
                        className="text-indigo-600 hover:underline dark:text-indigo-400"
                      >
                        Open
                      </Link>
                    ) : (
                      <span className="text-slate-400 dark:text-slate-500">—</span>
                    )}
                  </Td>
                  <Td className="whitespace-nowrap text-right">
                    <Button variant="ghost" onClick={() => setDeliveriesFor(alert)}>
                      Deliveries
                    </Button>
                    {canWrite && alert.status === "FIRING" && (
                      <>
                        <Button variant="ghost" onClick={() => void act(alert, "acknowledge")}>
                          Acknowledge
                        </Button>
                        <Button variant="ghost" onClick={() => void act(alert, "suppress")}>
                          Suppress 1h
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
    </div>
  );
}

function deliveryTone(
  status: NotificationDeliveryDTO["status"],
): "neutral" | "success" | "warning" | "danger" | "info" {
  switch (status) {
    case "SENT":
      return "success";
    case "FAILED":
      return "danger";
    case "RETRYING":
      return "warning";
    default:
      return "info";
  }
}

function DeliveriesPanel({ alert, onClose }: { alert: AlertDTO; onClose: () => void }) {
  const [deliveries, setDeliveries] = useState<NotificationDeliveryDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiFetch<{ items: NotificationDeliveryDTO[] }>(`/alerts/${alert.id}/deliveries`)
      .then((result) => {
        if (!cancelled) setDeliveries(result.items);
      })
      .catch((err) => {
        if (!cancelled) setError(errorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, [alert.id]);

  return (
    <Card className="mb-6 p-4">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          Notification deliveries — {alert.ruleName}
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
      {!deliveries ? (
        <Spinner />
      ) : deliveries.length === 0 ? (
        <EmptyState title="No delivery attempts" hint="No notification channels were routed for this alert." />
      ) : (
        <Table>
          <thead>
            <tr>
              <Th>Channel</Th>
              <Th>Status</Th>
              <Th>Attempts</Th>
              <Th>Next attempt</Th>
              <Th>Delivered</Th>
              <Th>Error</Th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
            {deliveries.map((delivery) => (
              <tr key={delivery.id}>
                <Td>{delivery.channel}</Td>
                <Td>
                  <Badge tone={deliveryTone(delivery.status)}>{delivery.status}</Badge>
                </Td>
                <Td>{delivery.attempts}</Td>
                <Td className="whitespace-nowrap">{formatDate(delivery.nextAttemptAt)}</Td>
                <Td className="whitespace-nowrap">{formatDate(delivery.deliveredAt)}</Td>
                <Td className="max-w-64">
                  <span className="block truncate">{delivery.lastError ?? "—"}</span>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </Card>
  );
}

function RulesView() {
  const { hasPermission } = useAuth();
  const canWrite = hasPermission("alert:write");

  const [data, setData] = useState<ListResponse<AlertRuleDTO> | null>(null);
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
      const result = await apiFetch<ListResponse<AlertRuleDTO>>(`/alerts/rules?${params}`);
      setData(result);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [page]);

  useEffect(() => {
    void load();
  }, [load]);

  const toggleEnabled = async (rule: AlertRuleDTO) => {
    try {
      await apiFetch(`/alerts/rules/${rule.id}`, {
        method: "PATCH",
        body: JSON.stringify({ enabled: !rule.enabled }),
      });
      void load();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const remove = async (rule: AlertRuleDTO) => {
    if (!window.confirm(`Delete alert rule “${rule.name}”?`)) return;
    try {
      await apiFetch<void>(`/alerts/rules/${rule.id}`, { method: "DELETE" });
      void load();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const totalPages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Rules are evaluated by the background worker on each sweep; firing is deduplicated per
          rule, scope and evaluation window.
        </p>
        {canWrite && (
          <Button onClick={() => setShowForm((v) => !v)}>
            {showForm ? "Cancel" : "New rule"}
          </Button>
        )}
      </div>

      {showForm && canWrite && (
        <CreateRuleForm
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

      <Card>
        {!data ? (
          <Spinner />
        ) : data.items.length === 0 ? (
          <EmptyState title="No alert rules" hint="Create a rule to start alerting on monitoring data." />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Name</Th>
                <Th>Metric</Th>
                <Th>Condition</Th>
                <Th>Window</Th>
                <Th>Severity</Th>
                <Th>Auto incident</Th>
                <Th>Channels</Th>
                <Th>Enabled</Th>
                {canWrite && <Th />}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {data.items.map((rule) => (
                <tr key={rule.id}>
                  <Td className="font-medium text-slate-900 dark:text-slate-100">{rule.name}</Td>
                  <Td>{rule.metric}</Td>
                  <Td>
                    {rule.operator} {rule.threshold}
                  </Td>
                  <Td>{rule.windowSeconds}s</Td>
                  <Td>
                    <Badge tone={alertSeverityTone(rule.severity)}>{rule.severity}</Badge>
                  </Td>
                  <Td>{rule.autoCreateIncident ? "Yes" : "No"}</Td>
                  <Td>{rule.notificationChannels.join(", ") || "—"}</Td>
                  <Td>
                    <Badge tone={rule.enabled ? "success" : "neutral"}>
                      {rule.enabled ? "Enabled" : "Disabled"}
                    </Badge>
                  </Td>
                  {canWrite && (
                    <Td className="whitespace-nowrap text-right">
                      <Button variant="ghost" onClick={() => void toggleEnabled(rule)}>
                        {rule.enabled ? "Disable" : "Enable"}
                      </Button>
                      <Button variant="ghost" onClick={() => void remove(rule)}>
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

function CreateRuleForm({ onCreated }: { onCreated: () => void }) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [metric, setMetric] = useState("errorRate");
  const [operator, setOperator] = useState("GT");
  const [threshold, setThreshold] = useState("1");
  const [windowSeconds, setWindowSeconds] = useState("300");
  const [severity, setSeverity] = useState<AlertSeverity>("WARNING");
  const [autoCreateIncident, setAutoCreateIncident] = useState(false);
  const [channels, setChannels] = useState<string[]>([]);
  const [projectId, setProjectId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const toggleChannel = (channel: string) => {
    setChannels((current) =>
      current.includes(channel)
        ? current.filter((c) => c !== channel)
        : [...current, channel],
    );
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await apiFetch("/alerts/rules", {
        method: "POST",
        body: JSON.stringify({
          name,
          description: description || undefined,
          projectId: projectId || undefined,
          metric,
          operator,
          threshold: Number(threshold),
          windowSeconds: Number(windowSeconds),
          severity,
          autoCreateIncident,
          notificationChannels: channels,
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
          <Label>Description (optional)</Label>
          <Input value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        <div>
          <Label>Metric</Label>
          <Select value={metric} onChange={(e) => setMetric(e.target.value)}>
            {MONITORING_METRICS.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label>Severity</Label>
          <Select value={severity} onChange={(e) => setSeverity(e.target.value as AlertSeverity)}>
            {ALERT_SEVERITIES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label>Operator</Label>
          <Select value={operator} onChange={(e) => setOperator(e.target.value)}>
            {ALERT_OPERATORS.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label>Threshold</Label>
          <Input
            required
            type="number"
            step="any"
            value={threshold}
            onChange={(e) => setThreshold(e.target.value)}
          />
        </div>
        <div>
          <Label>Evaluation window (seconds, min 30)</Label>
          <Input
            required
            type="number"
            min={30}
            max={86400}
            value={windowSeconds}
            onChange={(e) => setWindowSeconds(e.target.value)}
          />
        </div>
        <div>
          <Label>Project id (optional — scope to one project)</Label>
          <Input value={projectId} onChange={(e) => setProjectId(e.target.value)} />
        </div>
        <div className="sm:col-span-2">
          <Label>Notification channels</Label>
          <div className="mt-1 flex flex-wrap gap-4">
            {NOTIFICATION_CHANNELS.map((channel) => (
              <label
                key={channel}
                className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300"
              >
                <input
                  type="checkbox"
                  checked={channels.includes(channel)}
                  onChange={() => toggleChannel(channel)}
                />
                {channel}
              </label>
            ))}
          </div>
          <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">
            EMAIL/WEBHOOK deliveries fail honestly when no transport is configured.
          </p>
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300">
          <input
            type="checkbox"
            checked={autoCreateIncident}
            onChange={(e) => setAutoCreateIncident(e.target.checked)}
          />
          Auto-create an incident when firing
        </label>
        <div className="flex items-end sm:col-span-2">
          <Button type="submit" disabled={busy || name.trim().length === 0}>
            {busy ? "Creating…" : "Create rule"}
          </Button>
        </div>
      </form>
    </Card>
  );
}
