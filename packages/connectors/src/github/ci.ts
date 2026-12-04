import { ExecutionStatus } from "@premortem/shared";
import { ConnectorError } from "../errors";
import {
  CiCapability,
  CiJob,
  CiRun,
  CiWorkflow,
  ConnectorDefinition,
  ConnectorInstance,
  ConnectorRuntime,
} from "../types";
import { createInstallationTokenProvider, validateAppCredentials } from "./appAuth";
import { GitHubAuth, GitHubClient } from "./common";

/**
 * GitHub Actions CI connector — the first real CI integration (spec §3.4).
 *
 * Supports workflow listing, manual workflow_dispatch triggering where the
 * repository workflow declares it, run status retrieval, history, job/step
 * details and cancellation. All reads go through the actual GitHub API —
 * results are never fabricated (spec §6 rule 6).
 */

export const githubCiDefinition: ConnectorDefinition = {
  id: "github-ci",
  name: "GitHub Actions (CI)",
  category: "CI",
  version: "1.0.0",
  description:
    "Trigger and track GitHub Actions workflows: workflow discovery, manual dispatch, run status, jobs, steps and cancellation.",
  capabilities: ["ci.workflows.read", "ci.workflows.trigger", "ci.runs.read", "ci.runs.cancel"],
  configFields: [],
  credentialFields: [
    {
      key: "token",
      label: "Personal access token",
      required: false,
      help: "Fine-grained PAT with Actions: read/write (workflow dispatch needs write). Alternative to GitHub App credentials.",
    },
    { key: "appId", label: "GitHub App ID", required: false },
    { key: "installationId", label: "Installation ID", required: false },
    { key: "privateKeyPem", label: "App private key (PEM)", required: false },
  ],
  create(runtime: ConnectorRuntime): ConnectorInstance {
    return createGitHubCiConnector(runtime);
  },
};

/**
 * Maps GitHub Actions run status + conclusion to the platform's execution
 * status vocabulary (spec §3.4: Not configured / Connected / Running /
 * Succeeded / Failed / Cancelled / Unknown).
 */
export function mapCiStatus(status: string, conclusion?: string | null): ExecutionStatus {
  switch (status) {
    case "queued":
    case "in_progress":
    case "pending":
    case "requested":
    case "waiting":
      return "RUNNING";
    case "completed":
      switch (conclusion) {
        case "success":
          return "SUCCEEDED";
        case "failure":
        case "timed_out":
        case "startup_failure":
          return "FAILED";
        case "cancelled":
        case "skipped":
          return "CANCELLED";
        default:
          return "UNKNOWN";
      }
    default:
      return "UNKNOWN";
  }
}

export function createGitHubCiConnector(runtime: ConnectorRuntime): ConnectorInstance {
  async function buildAuth(): Promise<GitHubAuth> {
    const [token, appId, installationId, privateKeyPem] = await Promise.all([
      runtime.secrets.get("token"),
      runtime.secrets.get("appId"),
      runtime.secrets.get("installationId"),
      runtime.secrets.get("privateKeyPem"),
    ]);
    const hasToken = Boolean(token);
    const hasApp = Boolean(appId || installationId || privateKeyPem);
    if (hasToken === hasApp) {
      throw new ConnectorError(
        "CONFIG_INVALID",
        hasToken
          ? "Provide either a personal access token OR GitHub App credentials, not both"
          : "Provide a personal access token or GitHub App credentials (appId, installationId, privateKeyPem)",
      );
    }
    if (hasToken) {
      return { kind: "token", token: token as string };
    }
    try {
      const creds = validateAppCredentials(
        appId as string,
        installationId as string,
        privateKeyPem as string,
      );
      return { kind: "app", installationToken: createInstallationTokenProvider(runtime.http, creds) };
    } catch (err) {
      throw new ConnectorError("CONFIG_INVALID", (err as Error).message);
    }
  }

  async function client(): Promise<GitHubClient> {
    return new GitHubClient({ http: runtime.http, auth: await buildAuth() });
  }

  const ci: CiCapability = {
    async listWorkflows(repo) {
      const gh = await client();
      // GitHub returns { total_count, workflows: [...] } — not a bare array.
      const res = (await gh.request(
        `/repos/${repo}/actions/workflows?per_page=100`,
      )) as { workflows?: Record<string, unknown>[] };
      return (res.workflows ?? []).map(
        (w): CiWorkflow => ({
          id: Number(w.id ?? 0),
          name: String(w.name ?? ""),
          path: String(w.path ?? ""),
          state: String(w.state ?? "unknown"),
          url: String(w.html_url ?? ""),
        }),
      );
    },

    async triggerWorkflow(repo, workflowId, ref, inputs = {}) {
      const gh = await client();
      // workflow_dispatch responds 204; GitHub may queue the run asynchronously.
      await gh.request(`/repos/${repo}/actions/workflows/${workflowId}/dispatches`, {
        method: "POST",
        body: { ref, inputs },
      });
      return { accepted: true };
    },

    async getRun(repo, runId) {
      const gh = await client();
      const run = (await gh.request(`/repos/${repo}/actions/runs/${runId}`)) as Record<string, unknown>;
      return toRun(run);
    },

    async listRuns(repo, opts = {}) {
      const gh = await client();
      const limit = Math.min(100, Math.max(1, opts.limit ?? 20));
      const params = new URLSearchParams();
      params.set("per_page", String(limit));
      if (opts.branch) params.set("branch", opts.branch);
      if (opts.status) params.set("status", opts.status);
      const runs = (await gh.request(`/repos/${repo}/actions/runs?${params.toString()}`)) as {
        workflow_runs?: unknown[];
      };
      return (runs.workflow_runs ?? []).map((r) => toRun(r as Record<string, unknown>));
    },

    async cancelRun(repo, runId) {
      const gh = await client();
      await gh.request(`/repos/${repo}/actions/runs/${runId}/cancel`, { method: "POST" });
    },

    async getJobs(repo, runId) {
      const gh = await client();
      const jobs = (await gh.request(`/repos/${repo}/actions/runs/${runId}/jobs?per_page=100`)) as {
        jobs?: unknown[];
      };
      return (jobs.jobs ?? []).map((j) => toJob(j as Record<string, unknown>));
    },
  };

  const instance: ConnectorInstance = {
    async testConnection() {
      const gh = await client();
      const body = (await gh.request("/user")) as Record<string, unknown>;
      const login = String(body.login ?? "unknown");
      return {
        ok: true,
        message: `Connected to GitHub Actions as ${login}`,
        metadata: { login },
      };
    },

    async getHealth() {
      try {
        const result = await instance.testConnection();
        return { status: "CONNECTED", message: result.message, checkedAt: new Date() };
      } catch (err) {
        return {
          status: "ERROR",
          message: err instanceof Error ? err.message : "unknown error",
          checkedAt: new Date(),
        };
      }
    },

    ci,
  };

  return instance;
}

function toRun(run: Record<string, unknown>): CiRun {
  const status = String(run.status ?? "unknown");
  const conclusion = typeof run.conclusion === "string" ? run.conclusion : null;
  return {
    id: Number(run.id ?? 0),
    workflowId: typeof run.workflow_id === "number" ? run.workflow_id : undefined,
    name: typeof run.name === "string" ? run.name : undefined,
    // Uniform execution status across providers (spec Step 7).
    status: mapCiStatus(status, conclusion),
    conclusion,
    branch: typeof run.head_branch === "string" ? run.head_branch : undefined,
    commitSha: typeof run.head_sha === "string" ? run.head_sha : undefined,
    createdAt: String(run.created_at ?? ""),
    updatedAt: typeof run.updated_at === "string" ? run.updated_at : undefined,
    url: String(run.html_url ?? ""),
  };
}

function toJob(job: Record<string, unknown>): CiJob {
  const steps = Array.isArray(job.steps)
    ? (job.steps as Record<string, unknown>[]).map((s) => ({
        name: String(s.name ?? ""),
        status: String(s.status ?? "unknown"),
        conclusion: typeof s.conclusion === "string" ? s.conclusion : null,
      }))
    : [];
  return {
    id: Number(job.id ?? 0),
    name: String(job.name ?? ""),
    status: String(job.status ?? "unknown"),
    conclusion: typeof job.conclusion === "string" ? job.conclusion : null,
    steps,
  };
}
