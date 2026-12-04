export interface UnavailableFeature {
  path: string;
  title: string;
  phase: number;
  description: string;
}

/**
 * Navigation entries for capabilities that arrive in later phases. They are
 * rendered as honest "unavailable" states — no mock widgets, no fabricated
 * operational data (spec rule: never present simulated data as real).
 */
export const UNAVAILABLE_FEATURES: UnavailableFeature[] = [
  {
    path: "/risk",
    title: "Risk Analysis",
    phase: 4,
    description:
      "Predictive risk scoring across code, infrastructure and deployment patterns. The classification policy that will govern this engine is already manageable in Settings.",
  },
  {
    path: "/security",
    title: "Security",
    phase: 4,
    description:
      "Security scan ingestion, vulnerability correlation and the AI Security Gateway data controls.",
  },
  {
    path: "/deployments",
    title: "Deployments",
    phase: 3,
    description:
      "Deployment tracking, approval workflows and production change visibility.",
  },
  {
    path: "/incidents",
    title: "Incidents",
    phase: 6,
    description:
      "Incident intake, correlation and resolution tracking across environments.",
  },
  {
    path: "/reports",
    title: "Reports",
    phase: 7,
    description:
      "Executive and operational reporting generated from persisted platform data.",
  },
];

export function UnavailablePage({ feature }: { feature: UnavailableFeature }) {
  return (
    <div className="mx-auto max-w-2xl">
      <div className="rounded-lg border border-dashed border-slate-300 bg-white p-8 text-center dark:border-slate-700 dark:bg-slate-900">
        <span className="inline-flex rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400">
          Phase {feature.phase}
        </span>
        <h1 className="mt-4 text-2xl font-semibold text-slate-900 dark:text-slate-100">
          {feature.title}
        </h1>
        <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
          This capability is planned and not available yet. It will be implemented in Phase{" "}
          {feature.phase} of the Pre-Mortem AI roadmap.
        </p>
        <p className="mt-4 text-sm text-slate-600 dark:text-slate-300">
          {feature.description}
        </p>
      </div>
    </div>
  );
}
