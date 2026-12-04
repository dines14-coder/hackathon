import { useCallback, useEffect, useState } from "react";
import { AUDIT_OUTCOMES, AuditEventDTO, AuditOutcome, ListResponse } from "@premortem/shared";
import { apiFetch } from "../lib/api";
import { errorMessage, formatDate } from "../lib/format";
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  PageHeader,
  Select,
  Spinner,
  Table,
  Td,
  Th,
} from "../components/ui";

const PAGE_SIZE = 25;

const OUTCOME_TONES: Record<AuditOutcome, "success" | "danger" | "warning" | "neutral"> = {
  SUCCESS: "success",
  DENIED: "danger",
  FAILURE: "warning",
  INFO: "neutral",
};

export function Audit() {
  const [data, setData] = useState<ListResponse<AuditEventDTO> | null>(null);
  const [outcome, setOutcome] = useState<"" | AuditOutcome>("");
  const [action, setAction] = useState("");
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
      if (outcome) params.set("outcome", outcome);
      if (action) params.set("action", action);
      const result = await apiFetch<ListResponse<AuditEventDTO>>(`/audit?${params}`);
      setData(result);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [outcome, action, page]);

  useEffect(() => {
    void load();
  }, [load]);

  const totalPages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  return (
    <div>
      <PageHeader
        title="Audit log"
        description="Immutable record of every action in this tenant, including denied attempts."
      />

      {error && <Alert kind="error">{error}</Alert>}

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Select
          className="max-w-44"
          value={outcome}
          onChange={(e) => {
            setOutcome(e.target.value as "" | AuditOutcome);
            setPage(1);
          }}
        >
          <option value="">All outcomes</option>
          {AUDIT_OUTCOMES.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </Select>
        <Input
          className="max-w-xs"
          placeholder="Filter by action, e.g. auth.login"
          value={action}
          onChange={(e) => {
            setAction(e.target.value);
            setPage(1);
          }}
        />
      </div>

      <Card>
        {!data ? (
          <Spinner />
        ) : data.items.length === 0 ? (
          <EmptyState title="No audit events match these filters" />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>When</Th>
                <Th>Actor</Th>
                <Th>Action</Th>
                <Th>Resource</Th>
                <Th>Outcome</Th>
                <Th>IP</Th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {data.items.map((event) => (
                <tr key={event.id}>
                  <Td className="whitespace-nowrap">{formatDate(event.createdAt)}</Td>
                  <Td>{event.actorEmail}</Td>
                  <Td className="font-mono text-xs">{event.action}</Td>
                  <Td>
                    <span className="text-slate-500 dark:text-slate-400">{event.resourceType}</span>
                    {event.resourceId && (
                      <span className="font-mono text-xs"> · {event.resourceId.slice(0, 8)}</span>
                    )}
                  </Td>
                  <Td>
                    <Badge tone={OUTCOME_TONES[event.outcome]}>{event.outcome}</Badge>
                  </Td>
                  <Td className="font-mono text-xs">{event.ip ?? "—"}</Td>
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
