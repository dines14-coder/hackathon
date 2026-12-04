import { ConnectorError } from "../errors";
import { HttpClient } from "../types";

/**
 * Minimal GitHub REST client built on the SSRF-guarded HTTP transport.
 * Handles auth (PAT or GitHub App installation tokens), error taxonomy,
 * and pagination. No third-party SDK — bounded surface, auditable code.
 */

export type GitHubAuth =
  | { kind: "token"; token: string }
  | { kind: "app"; installationToken: () => Promise<string> };

export interface GitHubClientOptions {
  http: HttpClient;
  auth: GitHubAuth;
  /** Defaults to https://api.github.com (never taken from tenant config). */
  baseUrl?: string;
}

export function mapGitHubError(
  status: number,
  body: unknown,
  headers: Record<string, string>,
): never {
  const message =
    typeof body === "object" && body !== null && "message" in body
      ? String((body as { message: unknown }).message)
      : `GitHub API error ${status}`;
  if (status === 401) {
    throw new ConnectorError("AUTH_FAILED", message, status);
  }
  if (status === 429 || headers["x-ratelimit-remaining"] === "0") {
    throw new ConnectorError("RATE_LIMITED", message, status, true, {
      resetAt: headers["x-ratelimit-reset"],
    });
  }
  if (status === 403) {
    throw new ConnectorError("AUTH_FAILED", message, status);
  }
  if (status === 404) {
    throw new ConnectorError("NOT_FOUND", message, status);
  }
  if (status >= 500) {
    throw new ConnectorError("UPSTREAM_ERROR", message, status, true);
  }
  throw new ConnectorError("UPSTREAM_ERROR", message, status);
}

export class GitHubClient {
  private readonly baseUrl: string;

  constructor(private readonly opts: GitHubClientOptions) {
    this.baseUrl = opts.baseUrl ?? "https://api.github.com";
  }

  /** Low-level request; returns the parsed JSON body on 2xx. */
  async request(
    path: string,
    req: {
      method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
      body?: unknown;
      timeoutMs?: number;
    } = {},
  ): Promise<unknown> {
    const token = await this.resolveToken();
    const res = await this.opts.http.request(`${this.baseUrl}${path}`, {
      method: req.method ?? "GET",
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        ...(req.method && req.method !== "GET" ? { "content-type": "application/json" } : {}),
      },
      body: req.body,
      timeoutMs: req.timeoutMs,
    });
    if (res.status < 200 || res.status >= 300) {
      mapGitHubError(res.status, res.body, res.headers);
    }
    return res.body;
  }

  /**
   * Paginated listing over `?page=` endpoints. Bounded to `maxPages` to keep
   * external calls predictable; returns everything collected.
   */
  async requestPages<T>(
    path: (page: number) => string,
    maxPages = 10,
    pageSize = 100,
  ): Promise<T[]> {
    const collected: T[] = [];
    for (let page = 1; page <= maxPages; page++) {
      const separator = path(page).includes("?") ? "&" : "?";
      const body = (await this.request(`${path(page)}${separator}per_page=${pageSize}`)) as T[];
      collected.push(...body);
      if (body.length < pageSize) break;
    }
    return collected;
  }

  private async resolveToken(): Promise<string> {
    if (this.opts.auth.kind === "token") {
      if (!this.opts.auth.token) {
        throw new ConnectorError("CONFIG_INVALID", "GitHub token is empty");
      }
      return this.opts.auth.token;
    }
    return this.opts.auth.installationToken();
  }
}
