import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import {
  FINDING_STATUSES,
  FindingStatus,
  SecurityFindingDTO,
} from "@premortem/shared";
import { useAuth } from "../lib/auth";
import { apiFetch } from "../lib/api";
import { errorMessage, formatDate } from "../lib/format";
import {
  Alert,
  Button,
  Card,
  PageHeader,
  Select,
  Spinner,
} from "../components/ui";
import { FindingStatusBadge, SeverityBadge } from "../components/security";

/**
 * Finding detail (B4): shows the normalized finding plus an audited
 * lifecycle transition control. Status changes require security:write and
 * are recorded in the audit log server-side — the UI only sends the request.
 */
export function SecurityFindingDetail() {
  const { findingId } = useParams<{ findingId: string }>();
  const { hasPermission } = useAuth();
  const [finding, setFinding] = useState<SecurityFindingDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [nextStatus, setNextStatus] = useState<FindingStatus | "">("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      setFinding(await apiFetch<SecurityFindingDTO>(`/security/findings/${findingId}`));
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [findingId]);

  useEffect(() => {
    void load();
  }, [load]);

  const updateStatus = useCallback(async () => {
    if (!nextStatus) return;
    setSaving(true);
    try {
      const updated = await apiFetch<SecurityFindingDTO>(
        `/security/findings/${findingId}`,
        {
          method: "PATCH",
          body: JSON.stringify({ status: nextStatus }),
        },
      );
      setFinding(updated);
      setNextStatus("");
      setNotice(`Status changed to ${updated.status} — recorded in the audit log.`);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }, [findingId, nextStatus]);

  if (error && !finding) {
    return (
      <div>
        <PageHeader title="Security finding" />
        <Alert kind="error">{error}</Alert>
      </div>
    );
  }

  if (!finding) {
    return (
      <div>
        <PageHeader title="Security finding" />
        <Spinner />
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title={finding.ruleId}
        description={`${finding.repository}${finding.filePath ? ` · ${finding.filePath}${finding.line ? `:${finding.line}` : ""}` : ""}`}
        actions={
          <Link to={`/security/scans/${finding.scanId}`}>
            <Button variant="secondary">View scan</Button>
          </Link>
        }
      />

      {error && <Alert kind="error">{error}</Alert>}
      {notice && <Alert kind="success">{notice}</Alert>}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Finding
          </h2>
          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
            <Field label="Severity">
              <SeverityBadge severity={finding.severity} />
            </Field>
            <Field label="Status">
              <FindingStatusBadge status={finding.status} />
            </Field>
            <Field label="Scanner">{finding.scanner}</Field>
            <Field label="Repository">{finding.repository}</Field>
            <Field label="Branch">{finding.branch ?? "—"}</Field>
            <Field label="Commit">
              <span className="font-mono text-xs">{finding.commitSha ?? "—"}</span>
            </Field>
            <Field label="First seen">{formatDate(finding.firstSeenAt)}</Field>
            <Field label="Last seen">{formatDate(finding.lastSeenAt)}</Field>
          </dl>
        </Card>

        <Card className="p-5">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Details
          </h2>
          <dl className="mt-3 space-y-3 text-sm">
            <Field label="Message">{finding.message ?? "—"}</Field>
            <Field label="Evidence">
              {finding.evidence ? (
                <code className="block whitespace-pre-wrap break-all rounded bg-slate-100 px-2 py-1 font-mono text-xs text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                  {finding.evidence}
                </code>
              ) : (
                "—"
              )}
            </Field>
            <Field label="Reference">{finding.reference ?? "—"}</Field>
          </dl>
        </Card>
      </div>

      {hasPermission("security:write") && (
        <Card className="mt-4 p-5">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Update status
          </h2>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Lifecycle changes are audited and apply tenant-wide.
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Select
              className="max-w-56"
              value={nextStatus}
              onChange={(e) => setNextStatus(e.target.value as FindingStatus | "")}
            >
              <option value="">Select a status…</option>
              {FINDING_STATUSES.filter((s) => s !== finding.status).map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </Select>
            <Button disabled={!nextStatus || saving} onClick={() => void updateStatus()}>
              {saving ? "Saving…" : "Save status"}
            </Button>
          </div>
        </Card>
      )}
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
