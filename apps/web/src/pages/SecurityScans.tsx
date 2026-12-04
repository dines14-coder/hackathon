import { FormEvent, useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  ListResponse,
  SCANNER_KINDS,
  SCAN_STATUSES,
  ScannerKind,
  ScanStatus,
  SecurityScanDTO,
} from "@premortem/shared";
import { useAuth } from "../lib/auth";
import { apiFetch } from "../lib/api";
import { errorMessage, formatDate } from "../lib/format";
import {
  Alert,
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
import { ScanStatusBadge } from "../components/security";

const PAGE_SIZE = 25;

/**
 * Security scans (B4): scan history plus a request form. Requesting a scan
 * only persists a PENDING record and enqueues work for an isolated scan
 * worker — the browser never runs scanner binaries. The form requires
 * security:write; reading requires security:read.
 */
export function SecurityScans() {
  const { hasPermission } = useAuth();
  const [data, setData] = useState<ListResponse<SecurityScanDTO> | null>(null);
  const [scanner, setScanner] = useState<"" | ScannerKind>("");
  const [status, setStatus] = useState<"" | ScanStatus>("");
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // New scan form state.
  const [formScanner, setFormScanner] = useState<ScannerKind>("SEMGREP_SAST");
  const [repository, setRepository] = useState("");
  const [branch, setBranch] = useState("");
  const [commitSha, setCommitSha] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
      if (scanner) params.set("scanner", scanner);
      if (status) params.set("status", status);
      setData(await apiFetch<ListResponse<SecurityScanDTO>>(`/security/scans?${params}`));
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [scanner, status, page]);

  useEffect(() => {
    void load();
  }, [load]);

  const submit = useCallback(
    async (event: FormEvent) => {
      event.preventDefault();
      setSubmitting(true);
      try {
        const created = await apiFetch<SecurityScanDTO>("/security/scans", {
          method: "POST",
          body: JSON.stringify({
            scanner: formScanner,
            repository,
            branch: branch || undefined,
            commitSha: commitSha || undefined,
          }),
        });
        setNotice(
          `Scan queued (${created.scannerName}, ${created.repository}) — an isolated scan worker will run it.`,
        );
        setRepository("");
        setBranch("");
        setCommitSha("");
        setError(null);
        setPage(1);
        await load();
      } catch (err) {
        setError(errorMessage(err));
      } finally {
        setSubmitting(false);
      }
    },
    [formScanner, repository, branch, commitSha, load],
  );

  const totalPages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  return (
    <div>
      <PageHeader
        title="Security scans"
        description="Scanner runs executed by isolated scan workers against connected SCM repositories."
      />

      {error && <Alert kind="error">{error}</Alert>}
      {notice && <Alert kind="success">{notice}</Alert>}

      {hasPermission("security:write") && (
        <Card className="mb-6 p-5">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Request a scan
          </h2>
          <form className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-5" onSubmit={submit}>
            <div>
              <Label htmlFor="scan-scanner">Scanner</Label>
              <Select
                id="scan-scanner"
                className="mt-1"
                value={formScanner}
                onChange={(e) => setFormScanner(e.target.value as ScannerKind)}
              >
                {SCANNER_KINDS.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label htmlFor="scan-repository">Repository</Label>
              <Input
                id="scan-repository"
                className="mt-1"
                placeholder="owner/name"
                value={repository}
                onChange={(e) => setRepository(e.target.value)}
                required
              />
            </div>
            <div>
              <Label htmlFor="scan-branch">Branch</Label>
              <Input
                id="scan-branch"
                className="mt-1"
                placeholder="main"
                value={branch}
                onChange={(e) => setBranch(e.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="scan-commit">Commit SHA</Label>
              <Input
                id="scan-commit"
                className="mt-1 font-mono"
                placeholder="optional"
                value={commitSha}
                onChange={(e) => setCommitSha(e.target.value)}
              />
            </div>
            <div className="flex items-end">
              <Button disabled={submitting} type="submit">
                {submitting ? "Queuing…" : "Queue scan"}
              </Button>
            </div>
          </form>
        </Card>
      )}

      <div className="mb-4 flex flex-wrap items-center gap-3">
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
        <Select
          className="max-w-44"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as "" | ScanStatus);
            setPage(1);
          }}
        >
          <option value="">All statuses</option>
          {SCAN_STATUSES.map((s) => (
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
          <EmptyState
            title="No scans match these filters"
            hint="Scans are requested here or triggered by commits, pull requests and pipeline stages."
          />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Scanner</Th>
                <Th>Repository</Th>
                <Th>Status</Th>
                <Th>Findings</Th>
                <Th>Trigger</Th>
                <Th>Requested</Th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {data.items.map((scan) => (
                <tr key={scan.id}>
                  <Td>{scan.scannerName}</Td>
                  <Td>
                    <Link
                      to={`/security/scans/${scan.id}`}
                      className="font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                    >
                      {scan.repository}
                    </Link>
                    {scan.branch && (
                      <span className="block text-xs text-slate-500 dark:text-slate-400">
                        {scan.branch}
                      </span>
                    )}
                  </Td>
                  <Td>
                    <ScanStatusBadge status={scan.status} />
                  </Td>
                  <Td>{scan.findingsCount}</Td>
                  <Td className="font-mono text-xs">{scan.trigger}</Td>
                  <Td className="whitespace-nowrap">{formatDate(scan.createdAt)}</Td>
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
