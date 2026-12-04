import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { SCAN_SEVERITIES, SecurityScanDTO } from "@premortem/shared";
import { apiFetch } from "../lib/api";
import { errorMessage, formatDate } from "../lib/format";
import { Alert, Button, Card, PageHeader, Spinner } from "../components/ui";
import { OutcomeBadge, ScanStatusBadge, SeverityBadge } from "../components/security";

/**
 * Scan detail (B4): shows the persisted scan record — counts and outcome
 * only, exactly what the worker reported. Finding contents live in the
 * findings collection; the link filters findings by this scan.
 */
export function SecurityScanDetail() {
  const { scanId } = useParams<{ scanId: string }>();
  const [scan, setScan] = useState<SecurityScanDTO | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setScan(await apiFetch<SecurityScanDTO>(`/security/scans/${scanId}`));
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [scanId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (error && !scan) {
    return (
      <div>
        <PageHeader title="Security scan" />
        <Alert kind="error">{error}</Alert>
      </div>
    );
  }

  if (!scan) {
    return (
      <div>
        <PageHeader title="Security scan" />
        <Spinner />
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title={`${scan.scannerName} · ${scan.repository}`}
        description={`${scan.trigger} scan${scan.branch ? ` on ${scan.branch}` : ""}`}
        actions={
          <Link to={`/security/findings?scanId=${scan.id}`}>
            <Button variant="secondary">View findings</Button>
          </Link>
        }
      />

      {error && <Alert kind="error">{error}</Alert>}

      {scan.truncated && (
        <Alert kind="info">
          This scan's output was truncated — the results are incomplete and must not be
          treated as a full picture.
        </Alert>
      )}

      {scan.errorMessage && (
        <Alert kind="error">
          <span className="font-semibold">Scanner error:</span> {scan.errorMessage}
        </Alert>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Run
          </h2>
          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
            <Field label="Status">
              <ScanStatusBadge status={scan.status} />
            </Field>
            <Field label="Outcome">
              {scan.outcome ? <OutcomeBadge outcome={scan.outcome} /> : "—"}
            </Field>
            <Field label="Commit">
              <span className="font-mono text-xs">{scan.commitSha ?? "—"}</span>
            </Field>
            <Field label="Trigger ref">
              <span className="font-mono text-xs">{scan.triggerRef ?? "—"}</span>
            </Field>
            <Field label="Started">{formatDate(scan.startedAt)}</Field>
            <Field label="Finished">{formatDate(scan.finishedAt)}</Field>
            <Field label="Requested at">{formatDate(scan.createdAt)}</Field>
            <Field label="Findings">{scan.findingsCount}</Field>
          </dl>
        </Card>

        <Card className="p-5">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Findings by severity
          </h2>
          <dl className="mt-3 space-y-2">
            {SCAN_SEVERITIES.map((severity) => (
              <div key={severity} className="flex items-center justify-between text-sm">
                <dt>
                  <SeverityBadge severity={severity} />
                </dt>
                <dd className="text-slate-700 dark:text-slate-300">
                  {scan.severityCounts[severity] ?? 0}
                </dd>
              </div>
            ))}
          </dl>
          <p className="mt-4 text-xs text-slate-400 dark:text-slate-500">
            The scan record stores counts only. Findings are deduplicated and
            audited in the findings collection.
          </p>
        </Card>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500">
        {label}
      </dt>
      <dd className="mt-1 text-slate-700 dark:text-slate-300">{children}</dd>
    </div>
  );
}
