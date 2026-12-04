import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  FINDING_STATUSES,
  FindingStatus,
  ListResponse,
  SCANNER_KINDS,
  SCAN_SEVERITIES,
  ScannerKind,
  ScanSeverity,
  SecurityFindingDTO,
} from "@premortem/shared";
import { apiFetch } from "../lib/api";
import { errorMessage, formatDate } from "../lib/format";
import {
  Alert,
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
import { FindingStatusBadge, SeverityBadge } from "../components/security";

const PAGE_SIZE = 25;

/**
 * Findings list (B4): read-only browsing with server-side filters. Lifecycle
 * transitions happen on the finding detail page (security:write).
 */
export function SecurityFindings() {
  const [data, setData] = useState<ListResponse<SecurityFindingDTO> | null>(null);
  const [status, setStatus] = useState<"" | FindingStatus>("");
  const [severity, setSeverity] = useState<"" | ScanSeverity>("");
  const [scanner, setScanner] = useState<"" | ScannerKind>("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
      if (status) params.set("status", status);
      if (severity) params.set("severity", severity);
      if (scanner) params.set("scanner", scanner);
      if (q) params.set("q", q);
      setData(await apiFetch<ListResponse<SecurityFindingDTO>>(`/security/findings?${params}`));
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [status, severity, scanner, q, page]);

  useEffect(() => {
    void load();
  }, [load]);

  const totalPages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  return (
    <div>
      <PageHeader
        title="Security findings"
        description="Normalized scanner findings with deduplicated, audited lifecycles."
      />

      {error && <Alert kind="error">{error}</Alert>}

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Select
          className="max-w-40"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as "" | FindingStatus);
            setPage(1);
          }}
        >
          <option value="">All statuses</option>
          {FINDING_STATUSES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </Select>
        <Select
          className="max-w-40"
          value={severity}
          onChange={(e) => {
            setSeverity(e.target.value as "" | ScanSeverity);
            setPage(1);
          }}
        >
          <option value="">All severities</option>
          {SCAN_SEVERITIES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </Select>
        <Select
          className="max-w-44"
          value={scanner}
          onChange={(e) => {
            setScanner(e.target.value as "" | ScannerKind);
            setPage(1);
          }}
        >
          <option value="">All scanners</option>
          {SCANNER_KINDS.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </Select>
        <Input
          className="max-w-xs"
          placeholder="Search rule id, file or message"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
        />
      </div>

      <Card>
        {!data ? (
          <Spinner />
        ) : data.items.length === 0 ? (
          <EmptyState
            title="No findings match these filters"
            hint="Findings appear after a completed scan's results are ingested."
          />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Severity</Th>
                <Th>Rule</Th>
                <Th>Location</Th>
                <Th>Scanner</Th>
                <Th>Status</Th>
                <Th>Last seen</Th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {data.items.map((finding) => (
                <tr key={finding.id}>
                  <Td>
                    <SeverityBadge severity={finding.severity} />
                  </Td>
                  <Td>
                    <Link
                      to={`/security/findings/${finding.id}`}
                      className="font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                    >
                      {finding.ruleId}
                    </Link>
                    {finding.message && (
                      <span className="block max-w-md truncate text-xs text-slate-500 dark:text-slate-400">
                        {finding.message}
                      </span>
                    )}
                  </Td>
                  <Td className="font-mono text-xs">
                    {finding.repository}/{finding.filePath ?? ""}
                    {finding.line ? `:${finding.line}` : ""}
                  </Td>
                  <Td>{finding.scanner}</Td>
                  <Td>
                    <FindingStatusBadge status={finding.status} />
                  </Td>
                  <Td className="whitespace-nowrap">{formatDate(finding.lastSeenAt)}</Td>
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
