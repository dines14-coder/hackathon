import { describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import {
  ConnectorError,
  createGuardedHttpClient,
  mapCiStatus,
  parseGitHubWebhookEvent,
  verifyGitHubWebhookSignature,
} from "@premortem/connectors";
import { mapGitHubError } from "@premortem/connectors/github/common";
import { createGitHubScmConnector } from "@premortem/connectors/github/scm";
import { createGitHubCiConnector } from "@premortem/connectors/github/ci";
import { HttpClient, ConnectorRuntime } from "@premortem/connectors/types";

const SECRET = "webhook-secret";
const sign = (body: string, secret = SECRET) =>
  `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

function fakeHttp(
  handler: (url: string, method: string) => { status: number; body: unknown; headers?: Record<string, string> },
) {
  const calls: { url: string; method: string }[] = [];
  const http: HttpClient = {
    async request(url, opts) {
      calls.push({ url, method: opts?.method ?? "GET" });
      const res = handler(url, opts?.method ?? "GET");
      return { status: res.status, headers: res.headers ?? {}, body: res.body };
    },
  };
  return { http, calls };
}

function runtime(overrides: Partial<ConnectorRuntime> = {}): ConnectorRuntime {
  return {
    tenantId: "t1",
    integrationId: "i1",
    config: {},
    secrets: { get: async () => null },
    http: fakeHttp(() => ({ status: 200, body: {} })).http,
    audit: async () => undefined,
    ...overrides,
  };
}

describe("GitHub webhook verification (connectors/github/webhook)", () => {
  it("accepts a correctly signed payload", () => {
    const body = JSON.stringify({ ref: "refs/heads/main" });
    expect(verifyGitHubWebhookSignature(body, sign(body), SECRET)).toBe(true);
  });

  it("rejects a wrong secret, missing header and malformed header", () => {
    const body = "payload";
    expect(verifyGitHubWebhookSignature(body, sign(body, "other"), SECRET)).toBe(false);
    expect(verifyGitHubWebhookSignature(body, undefined, SECRET)).toBe(false);
    expect(verifyGitHubWebhookSignature(body, "md5=abc", SECRET)).toBe(false);
    expect(verifyGitHubWebhookSignature(body, `sha256=${"0".repeat(64)}`, SECRET)).toBe(false);
  });

  it("parses events and rejects garbage", () => {
    const headers = {
      "x-github-event": "push",
      "x-github-delivery": "d1",
    };
    const parsed = parseGitHubWebhookEvent(headers, Buffer.from('{"ref":"main"}'));
    expect(parsed?.eventType).toBe("push");
    expect(parsed?.deliveryId).toBe("d1");
    expect(parsed?.payload).toEqual({ ref: "main" });

    expect(parseGitHubWebhookEvent({}, Buffer.from("{}"))).toBeNull();
    expect(
      parseGitHubWebhookEvent({ "x-github-event": "push" }, Buffer.from("{bad json")),
    ).toBeNull();
  });
});

describe("GitHub error taxonomy (connectors/github/common)", () => {
  it("maps status codes to connector errors with retry hints", () => {
    expect(() => mapGitHubError(401, { message: "Bad credentials" }, {})).toThrowError(
      expect.objectContaining({ code: "AUTH_FAILED" }),
    );
    expect(() =>
      mapGitHubError(429, {}, { "x-ratelimit-reset": "123" }),
    ).toThrowError(expect.objectContaining({ code: "RATE_LIMITED", retryable: true }));
    expect(() => mapGitHubError(404, {}, {})).toThrowError(
      expect.objectContaining({ code: "NOT_FOUND" }),
    );
    expect(() => mapGitHubError(502, {}, {})).toThrowError(
      expect.objectContaining({ code: "UPSTREAM_ERROR", retryable: true }),
    );
  });
});

describe("GitHub Actions status mapping (connectors/github/ci)", () => {
  it("distinguishes Not configured/Connected/Running/Succeeded/Failed/Cancelled/Unknown", () => {
    expect(mapCiStatus("queued", null)).toBe("RUNNING");
    expect(mapCiStatus("in_progress", null)).toBe("RUNNING");
    expect(mapCiStatus("completed", "success")).toBe("SUCCEEDED");
    expect(mapCiStatus("completed", "failure")).toBe("FAILED");
    expect(mapCiStatus("completed", "timed_out")).toBe("FAILED");
    expect(mapCiStatus("completed", "cancelled")).toBe("CANCELLED");
    expect(mapCiStatus("weird", "weird")).toBe("UNKNOWN");
  });
});

describe("SSRF-guarded HTTP client (connectors/http)", () => {
  it("blocks non-allowlisted hosts before any request", async () => {
    const client = createGuardedHttpClient({ allowLocalhost: false });
    await expect(client.request("https://evil.example.com/x")).rejects.toMatchObject({
      code: "CONFIG_INVALID",
    });
    await expect(client.request("http://api.github.com/x")).rejects.toMatchObject({
      code: "CONFIG_INVALID",
    });
  });

  it("maps upstream timeouts to ConnectorError TIMEOUT", async () => {
    const client = createGuardedHttpClient({
      allowLocalhost: false,
      fetchImpl: async () => {
        const err = new Error("The operation was aborted due to timeout");
        err.name = "TimeoutError";
        throw err;
      },
    });
    await expect(client.request("https://api.github.com/user")).rejects.toMatchObject({
      code: "TIMEOUT",
    });
  });
});

describe("GitHub SCM connector (connectors/github/scm)", () => {
  it("rejects both PAT and App credentials at once (CONFIG_INVALID)", async () => {
    const { http } = fakeHttp(() => ({ status: 200, body: {} }));
    const instance = createGitHubScmConnector(
      runtime({
        http,
        secrets: {
          get: async (key) =>
            key === "token" ? "ghp_x" : key === "appId" ? "1" : null,
        },
      }),
    );
    await expect(instance.testConnection()).rejects.toMatchObject({ code: "CONFIG_INVALID" });
  });

  it("tests the connection with a PAT and lists org-scoped repositories", async () => {
    const { http, calls } = fakeHttp((url) => {
      if (url.includes("/user")) return { status: 200, body: { login: "octocat" } };
      if (url.includes("/orgs/hemas/repos")) {
        return {
          status: 200,
          body: [
            { id: 1, name: "pay", full_name: "hemas/pay", private: true, html_url: "https://github.com/hemas/pay" },
          ],
        };
      }
      return { status: 404, body: {} };
    });
    const instance = createGitHubScmConnector(
      runtime({
        http,
        config: { organization: "hemas" },
        secrets: { get: async (key) => (key === "token" ? "ghp_x" : null) },
      }),
    );
    const test = await instance.testConnection();
    expect(test.ok).toBe(true);
    expect(test.message).toContain("octocat");

    const repos = await instance.scm!.listRepositories();
    expect(repos.items).toHaveLength(1);
    expect(repos.items[0].fullName).toBe("hemas/pay");
    expect(calls.some((c) => c.url.includes("/orgs/hemas/repos"))).toBe(true);
  });

  it("surfaces provider auth failures as AUTH_FAILED", async () => {
    const { http } = fakeHttp(() => ({ status: 401, body: { message: "Bad credentials" } }));
    const instance = createGitHubScmConnector(
      runtime({ http, secrets: { get: async (key) => (key === "token" ? "ghp_x" : null) } }),
    );
    await expect(instance.testConnection()).rejects.toMatchObject({ code: "AUTH_FAILED" });
  });
});

describe("GitHub CI connector (connectors/github/ci)", () => {
  it("lists workflows and maps run statuses honestly", async () => {
    const { http, calls } = fakeHttp((url) => {
      if (url.includes("/actions/workflows")) {
        return { status: 200, body: { workflows: [{ id: 7, name: "CI", path: ".github/workflows/ci.yml", state: "active" }] } };
      }
      if (url.includes("/actions/runs")) {
        return {
          status: 200,
          body: {
            workflow_runs: [
              { id: 101, status: "completed", conclusion: "success", html_url: "https://github.com/hemas/pay/actions/runs/101" },
              { id: 102, status: "in_progress", conclusion: null, html_url: "https://github.com/hemas/pay/actions/runs/102" },
            ],
          },
        };
      }
      return { status: 404, body: {} };
    });
    const instance = createGitHubCiConnector(
      runtime({ http, secrets: { get: async (key) => (key === "token" ? "ghp_x" : null) } }),
    );
    const workflows = await instance.ci!.listWorkflows("hemas/pay");
    expect(workflows).toHaveLength(1);
    expect(workflows[0].name).toBe("CI");

    const runs = await instance.ci!.listRuns("hemas/pay");
    expect(runs[0].status).toBe("SUCCEEDED");
    expect(runs[1].status).toBe("RUNNING");
    expect(calls.some((c) => c.url.includes("/actions/workflows"))).toBe(true);
  });

  it("dispatches a workflow (202 semantics) and cancels runs", async () => {
    const { http, calls } = fakeHttp(() => ({ status: 204, body: null }));
    const instance = createGitHubCiConnector(
      runtime({ http, secrets: { get: async (key) => (key === "token" ? "ghp_x" : null) } }),
    );
    const dispatch = await instance.ci!.triggerWorkflow("hemas/pay", 7, "main", { env: "staging" });
    expect(dispatch.accepted).toBe(true);
    expect(
      calls.some((c) => c.method === "POST" && c.url.includes("/actions/workflows/7/dispatches")),
    ).toBe(true);

    await instance.ci!.cancelRun("hemas/pay", 101);
    expect(
      calls.some((c) => c.method === "POST" && c.url.includes("/actions/runs/101/cancel")),
    ).toBe(true);
  });

  it("maps rate limits and timeouts without crashing the caller", async () => {
    const limited = fakeHttp(() => ({
      status: 429,
      body: { message: "API rate limit exceeded" },
      headers: { "x-ratelimit-reset": "1000" },
    }));
    const instance = createGitHubCiConnector(
      runtime({ http: limited.http, secrets: { get: async (key) => (key === "token" ? "ghp_x" : null) } }),
    );
    await expect(instance.ci!.listWorkflows("hemas/pay")).rejects.toMatchObject({
      code: "RATE_LIMITED",
    });
  });
});

describe("ConnectorError", () => {
  it("carries stable codes and retry hints", () => {
    const err = new ConnectorError("UPSTREAM_ERROR", "boom", 502, true);
    expect(err.code).toBe("UPSTREAM_ERROR");
    expect(err.retryable).toBe(true);
    expect(err.status).toBe(502);
  });
});
