import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  AuditEventDTO,
  DashboardStatsDTO,
  ENVIRONMENT_KIND_LABELS,
  EnvironmentKind,
} from "@premortem/shared";
import { apiFetch } from "../lib/api";
import { errorMessage, formatDate } from "../lib/format";
import {
  Alert,
  Badge,
  Card,
  EmptyState,
  PageHeader,
  Spinner,
  Table,
  Td,
  Th,
} from "../components/ui";

const OUTCOME_TONES: Record<
  AuditEventDTO["outcome"],
  "success" | "danger" | "warning" | "neutral"
> = {
  SUCCESS: "success",
  DENIED: "danger",
  FAILURE: "warning",
  INFO: "neutral",
};

export function Dashboard() {
  const [stats, setStats] = useState<DashboardStatsDTO | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await apiFetch<DashboardStatsDTO>("/platform/dashboard");
        if (!cancelled) setStats(data);
      } catch (err) {
        if (!cancelled) setError(errorMessage(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (error) return <Alert kind="error">{error}</Alert>;
  if (!stats) return <Spinner />;

  const kindEntries = (Object.entries(stats.environmentsByKind) as [
    EnvironmentKind,
    number,
  ][]).filter(([, count]) => count > 0);

  return (
    <div>
      <PageHeader
        title="Dashboard"
        description="Foundation phase — live data from your tenant only."
      />

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Projects"
          value={stats.projects}
          hint={`${stats.activeProjects} active`}
          to="/projects"
        />
        <StatCard
          label="Environments"
          value={stats.environments}
          hint={kindEntries.map(([kind]) => ENVIRONMENT_KIND_LABELS[kind]).join(", ") || undefined}
          to="/environments"
        />
        <StatCard
          label="Users"
          value={stats.users}
          hint={`${stats.pendingInvites} pending invite${stats.pendingInvites === 1 ? "" : "s"}`}
          to="/users"
        />
        <Card className="p-5">
          <p className="text-sm font-medium text-slate-500 dark:text-slate-400">
            Environment kinds
          </p>
          <p className="mt-2 text-2xl font-semibold text-slate-900 dark:text-slate-100">
            {kindEntries.length}
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {kindEntries.map(([kind, count]) => (
              <Badge key={kind} tone={kind === "PRODUCTION" ? "danger" : "neutral"}>
                {ENVIRONMENT_KIND_LABELS[kind]} · {count}
              </Badge>
            ))}
            {kindEntries.length === 0 && (
              <span className="text-xs text-slate-400 dark:text-slate-500">None yet</span>
            )}
          </div>
        </Card>
      </div>

      <h2 className="mb-3 mt-8 text-lg font-semibold text-slate-900 dark:text-slate-100">
        Recent activity
      </h2>
      <Card>
        {stats.recentActivity.length === 0 ? (
          <EmptyState title="No activity yet" hint="Actions you take will show up here." />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>When</Th>
                <Th>Actor</Th>
                <Th>Action</Th>
                <Th>Resource</Th>
                <Th>Outcome</Th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {stats.recentActivity.map((event) => (
                <tr key={event.id}>
                  <Td className="whitespace-nowrap">{formatDate(event.createdAt)}</Td>
                  <Td>{event.actorEmail}</Td>
                  <Td className="font-mono text-xs">{event.action}</Td>
                  <Td>
                    {event.resourceType}
                    {event.resourceId ? ` · ${event.resourceId.slice(0, 8)}` : ""}
                  </Td>
                  <Td>
                    <Badge tone={OUTCOME_TONES[event.outcome]}>{event.outcome}</Badge>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </div>
  );
}

function StatCard({
  label,
  value,
  hint,
  to,
}: {
  label: string;
  value: number;
  hint?: string;
  to: string;
}) {
  return (
    <Link to={to}>
      <Card className="p-5 transition-shadow hover:shadow-md">
        <p className="text-sm font-medium text-slate-500 dark:text-slate-400">{label}</p>
        <p className="mt-2 text-2xl font-semibold text-slate-900 dark:text-slate-100">{value}</p>
        {hint && <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">{hint}</p>}
      </Card>
    </Link>
  );
}
