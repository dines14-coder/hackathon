import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { SCAN_SEVERITIES, SecurityOverviewDTO } from "@premortem/shared";
import { apiFetch } from "../lib/api";
import { errorMessage } from "../lib/format";
import { Alert, Card, PageHeader, Spinner } from "../components/ui";
import { SeverityBadge } from "../components/security";

/**
 * Security Command Center overview (B4). Every number comes from the
 * server-side overview metrics endpoint — nothing is computed or guessed in
 * the browser.
 */
export function SecurityOverview() {
  const [overview, setOverview] = useState<SecurityOverviewDTO | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setOverview(await apiFetch<SecurityOverviewDTO>("/security/overview"));
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div>
      <PageHeader
        title="Security Command Center"
        description="Findings and scan activity from the scanner workers, persisted per tenant."
      />

      {error && <Alert kind="error">{error}</Alert>}

      {!overview ? (
        <Spinner />
      ) : (
        <>
          <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
            <StatCard label="Open findings" value={overview.openFindings} />
            <StatCard label="Total findings" value={overview.totalFindings} />
            <StatCard label="Active scans" value={overview.activeScans} />
            <StatCard label="Scans (24h)" value={overview.recentScans} />
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Card className="p-5">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Findings by severity
              </h2>
              <dl className="mt-3 space-y-2">
                {SCAN_SEVERITIES.map((severity) => (
                  <div
                    key={severity}
                    className="flex items-center justify-between text-sm"
                  >
                    <dt>
                      <SeverityBadge severity={severity} />
                    </dt>
                    <dd className="text-slate-700 dark:text-slate-300">
                      {overview.bySeverity[severity] ?? 0}
                    </dd>
                  </div>
                ))}
              </dl>
            </Card>

            <Card className="p-5">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Shortcuts
              </h2>
              <div className="mt-3 space-y-2 text-sm">
                <Link
                  to="/security/findings"
                  className="block rounded-md px-3 py-2 text-indigo-600 hover:bg-indigo-50 dark:text-indigo-400 dark:hover:bg-indigo-950"
                >
                  Browse findings
                </Link>
                <Link
                  to="/security/scans"
                  className="block rounded-md px-3 py-2 text-indigo-600 hover:bg-indigo-50 dark:text-indigo-400 dark:hover:bg-indigo-950"
                >
                  View scan history
                </Link>
              </div>
              <p className="mt-4 text-xs text-slate-400 dark:text-slate-500">
                Findings are ingested from completed scanner runs by the scan
                workers. Secret evidence is redacted before it is stored.
              </p>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}

function StatCard({ label, value }: { label: string; value: number }) {
  return (
    <Card className="p-5">
      <p className="text-sm text-slate-500 dark:text-slate-400">{label}</p>
      <p className="mt-1 text-3xl font-semibold text-slate-900 dark:text-slate-100">
        {value}
      </p>
    </Card>
  );
}
