import { ConnectorError } from "../errors";
import {
  ConnectorDefinition,
  ConnectorInstance,
  ConnectorRuntime,
  ScmBranch,
  ScmCapability,
  ScmChangedFile,
  ScmCommit,
  ScmPullRequest,
  ScmRepository,
} from "../types";
import { createInstallationTokenProvider, validateAppCredentials } from "./appAuth";
import { GitHubAuth, GitHubClient } from "./common";
import { parseGitHubWebhookEvent, verifyGitHubWebhookSignature } from "./webhook";

/**
 * GitHub SCM connector — the first real SCM integration (spec §3.3).
 *
 * Auth modes (least privilege preferred):
 * - Personal access token (fine-grained: repository metadata read).
 * - GitHub App (appId + installationId + private key PEM) — installation
 *   tokens are minted per request window and cached.
 *
 * Credentials are resolved through the runtime secret provider and are never
 * returned by any API response.
 */

export const githubScmDefinition: ConnectorDefinition = {
  id: "github-scm",
  name: "GitHub (SCM)",
  category: "SCM",
  version: "1.0.0",
  description:
    "Connect a GitHub repository or installation: repositories, branches, commit history, pull requests and changed files — with signed webhook ingestion.",
  capabilities: [
    "scm.repositories.read",
    "scm.branches.read",
    "scm.commits.read",
    "scm.pullrequests.read",
    "scm.changedfiles.read",
    "scm.webhooks.push",
    "scm.webhooks.pull_request",
  ],
  configFields: [
    {
      key: "organization",
      label: "Organization (optional)",
      type: "text",
      placeholder: "hemas",
      help: "Restrict the repository list to one organization. Leave empty for personal + org repositories.",
    },
  ],
  credentialFields: [
    {
      key: "token",
      label: "Personal access token",
      required: false,
      help: "Fine-grained PAT with repository metadata read. Alternative to GitHub App credentials.",
    },
    { key: "appId", label: "GitHub App ID", required: false },
    { key: "installationId", label: "Installation ID", required: false },
    {
      key: "privateKeyPem",
      label: "App private key (PEM)",
      required: false,
      help: "PEM private key generated when the GitHub App was created.",
    },
    {
      key: "webhookSecret",
      label: "Webhook secret",
      required: false,
      help: "HMAC secret used to verify X-Hub-Signature-256. Required to receive webhooks.",
    },
  ],
  create(runtime: ConnectorRuntime): ConnectorInstance {
    return createGitHubScmConnector(runtime);
  },
};

export function createGitHubScmConnector(runtime: ConnectorRuntime): ConnectorInstance {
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

  const scm: ScmCapability = {
    async listRepositories(opts = {}) {
      const gh = await client();
      const org = runtime.config.organization?.trim();
      const query = opts.query?.trim();
      const page = Math.max(1, opts.page ?? 1);
      const pageSize = Math.min(100, Math.max(1, opts.pageSize ?? 30));

      if (org) {
        // Organization-scoped listing.
        const repos = (await gh.request(
          `/orgs/${encodeURIComponent(org)}/repos?page=${page}&per_page=${pageSize}&sort=updated`,
        )) as unknown[];
        return {
          items: repos.map(toRepository),
          total: repos.length >= pageSize ? page * pageSize : (page - 1) * pageSize + repos.length,
        };
      }

      if (query) {
        // GitHub search API: repository search, sorted by stars.
        const res = (await gh.request(
          `/search/repositories?q=${encodeURIComponent(query)}&page=${page}&per_page=${pageSize}`,
        )) as { items?: unknown[]; total_count?: number };
        return {
          items: (res.items ?? []).map(toRepository),
          total: res.total_count ?? 0,
        };
      }

      const repos = (await gh.request(
        `/user/repos?affiliation=owner,collaborator,organization_member&page=${page}&per_page=${pageSize}&sort=updated`,
      )) as unknown[];
      return {
        items: repos.map(toRepository),
        total: repos.length >= pageSize ? page * pageSize : (page - 1) * pageSize + repos.length,
      };
    },

    async listBranches(repo) {
      const gh = await client();
      const branches = (await gh.requestPages<unknown>((p) => `/repos/${repo}/branches?page=${p}`, 10, 100)) as Record<string, unknown>[];
      return branches.map(
        (b): ScmBranch => ({ name: String(b.name ?? "") }),
      );
    },

    async listCommits(repo, opts = {}) {
      const gh = await client();
      const limit = Math.min(100, Math.max(1, opts.limit ?? 20));
      const suffix = opts.branch ? `&sha=${encodeURIComponent(opts.branch)}` : "";
      const commits = (await gh.request(
        `/repos/${repo}/commits?per_page=${limit}${suffix}`,
      )) as Record<string, unknown>[];
      return commits.map(
        (c): ScmCommit => ({
          sha: String(c.sha ?? ""),
          message: String((c.commit as Record<string, unknown>)?.message ?? "").split("\n")[0],
          author: String(
            ((c.commit as Record<string, unknown>)?.author as Record<string, unknown> | undefined)?.name ??
              ((c.author as Record<string, unknown> | undefined)?.login ?? ""),
          ),
          committedAt: String(
            ((c.commit as Record<string, unknown>)?.committer as Record<string, unknown> | undefined)?.date ?? "",
          ),
        }),
      );
    },

    async getPullRequest(repo, number) {
      const gh = await client();
      const pr = (await gh.request(`/repos/${repo}/pulls/${number}`)) as Record<string, unknown>;
      return toPullRequest(pr);
    },

    async listChangedFiles(repo, number) {
      const gh = await client();
      const files = (await gh.request(`/repos/${repo}/pulls/${number}/files`)) as Record<string, unknown>[];
      return files.map(
        (f): ScmChangedFile => ({
          filename: String(f.filename ?? ""),
          status: String(f.status ?? "unknown"),
          additions: typeof f.additions === "number" ? f.additions : undefined,
          deletions: typeof f.deletions === "number" ? f.deletions : undefined,
        }),
      );
    },
  };

  const instance: ConnectorInstance = {
    async testConnection() {
      const gh = await client();
      // Least-privilege probe: user identity (PAT) or app info (installation).
      const body = (await gh.request("/user")) as Record<string, unknown>;
      const login = String(body.login ?? "unknown");
      return {
        ok: true,
        message: `Connected to GitHub as ${login}`,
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

    scm,

    verifyWebhook(rawBody, signatureHeader) {
      // Secret resolution is async, so the caller resolves the secret and
      // passes it via the closure below.
      return verifyWithSecret(rawBody, signatureHeader);
    },

    parseWebhookEvent(headers, rawBody) {
      return parseGitHubWebhookEvent(headers, rawBody);
    },
  };

  // Webhook secret is cached per runtime for the signature check.
  let cachedSecret: string | null | undefined;
  async function webhookSecret(): Promise<string | null> {
    if (cachedSecret === undefined) {
      cachedSecret = await runtime.secrets.get("webhookSecret");
    }
    return cachedSecret;
  }
  async function verifyWithSecret(rawBody: Buffer, signatureHeader: string | undefined): Promise<boolean> {
    const secret = await webhookSecret();
    if (!secret) return false;
    return verifyGitHubWebhookSignature(rawBody, signatureHeader, secret);
  }

  return instance;
}

function toRepository(raw: unknown): ScmRepository {
  const r = (raw ?? {}) as Record<string, unknown>;
  const owner = (r.owner as Record<string, unknown> | undefined)?.login ?? "";
  return {
    id: String(r.id ?? ""),
    name: String(r.name ?? ""),
    fullName: String(r.full_name ?? (owner ? `${owner}/${r.name}` : "")),
    defaultBranch: typeof r.default_branch === "string" ? r.default_branch : undefined,
    private: Boolean(r.private),
    url: String(r.html_url ?? ""),
    description: typeof r.description === "string" ? r.description : undefined,
  };
}

function toPullRequest(pr: Record<string, unknown>): ScmPullRequest {
  return {
    number: Number(pr.number ?? 0),
    title: String(pr.title ?? ""),
    state: String(pr.state ?? "unknown"),
    headRef: String((pr.head as Record<string, unknown>)?.ref ?? ""),
    baseRef: String((pr.base as Record<string, unknown>)?.ref ?? ""),
    author: String((pr.user as Record<string, unknown>)?.login ?? ""),
    url: String(pr.html_url ?? ""),
  };
}
