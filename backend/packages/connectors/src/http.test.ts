import { describe, expect, it, vi } from "vitest";
import { ConnectorError } from "./errors";
import { createGuardedHttpClient, isAllowedHost } from "./http";

/** Mock fetch returning a canned JSON response. */
function okFetch(body: unknown): typeof fetch {
  return vi.fn(async () => {
    const headers = new Headers({ "content-type": "application/json" });
    return new Response(JSON.stringify(body), { status: 200, headers });
  }) as unknown as typeof fetch;
}

describe("isAllowedHost", () => {
  it("matches the allowlist case-insensitively", () => {
    expect(isAllowedHost("api.github.com", ["api.github.com"], false)).toBe(true);
    expect(isAllowedHost("API.GITHUB.COM", ["api.github.com"], false)).toBe(true);
    expect(isAllowedHost("evil.com", ["api.github.com"], false)).toBe(false);
  });

  it("admits loopback only when explicitly enabled", () => {
    expect(isAllowedHost("localhost", [], true)).toBe(true);
    expect(isAllowedHost("127.0.0.1", [], true)).toBe(true);
    expect(isAllowedHost("localhost", [], false)).toBe(false);
    expect(isAllowedHost("127.0.0.1", [], false)).toBe(false);
  });
});

describe("createGuardedHttpClient (SSRF guard)", () => {
  it("rejects non-HTTPS URLs before any request", async () => {
    const client = createGuardedHttpClient({ allowLocalhost: false, fetchImpl: okFetch({}) });
    await expect(client.request("http://api.github.com/x")).rejects.toMatchObject({
      code: "CONFIG_INVALID",
    });
  });

  it("rejects hosts outside the allowlist without connecting", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;
    const client = createGuardedHttpClient({
      allowlist: ["api.github.com"],
      fetchImpl,
    });
    await expect(client.request("https://169.254.169.254/latest/meta-data")).rejects.toMatchObject({
      code: "CONFIG_INVALID",
    });
    await expect(client.request("https://evil.example.com/steal")).rejects.toMatchObject({
      code: "CONFIG_INVALID",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("rejects malformed URLs", async () => {
    const client = createGuardedHttpClient({ fetchImpl: okFetch({}) });
    await expect(client.request("not a url")).rejects.toMatchObject({ code: "CONFIG_INVALID" });
  });

  it("proxies allowlisted HTTPS requests and parses JSON bodies", async () => {
    const spy = vi.fn(
      async (_input: string | URL, _init?: RequestInit): Promise<Response> => {
        const headers = new Headers({ "content-type": "application/json" });
        return new Response(JSON.stringify({ ok: true }), { status: 201, headers });
      },
    );
    const fetchImpl = spy as unknown as typeof fetch;
    const client = createGuardedHttpClient({ allowlist: ["api.github.com"], fetchImpl });
    const res = await client.request("https://api.github.com/repos/a/b", {
      method: "POST",
      body: { x: 1 },
    });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ ok: true });
    const init = spy.mock.calls[0]?.[1];
    expect(init?.redirect).toBe("error");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("maps upstream failures to retryable ConnectorErrors", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("network down");
    }) as unknown as typeof fetch;
    const client = createGuardedHttpClient({ allowlist: ["api.github.com"], fetchImpl });
    await expect(client.request("https://api.github.com/health")).rejects.toMatchObject({
      code: "UPSTREAM_ERROR",
      retryable: true,
    });
  });

  it("maps timeouts to retryable TIMEOUT errors", async () => {
    const abortError = new Error("The operation was aborted");
    abortError.name = "TimeoutError";
    const fetchImpl = vi.fn(async () => {
      throw abortError;
    }) as unknown as typeof fetch;
    const client = createGuardedHttpClient({ allowlist: ["api.github.com"], fetchImpl });
    await expect(client.request("https://api.github.com/slow")).rejects.toMatchObject({
      code: "TIMEOUT",
      retryable: true,
    });
  });
});

describe("ConnectorError", () => {
  it("carries code, status and retryability", () => {
    const rateLimited = new ConnectorError("RATE_LIMITED", "slow down", 429, true);
    expect(rateLimited.name).toBe("ConnectorError");
    expect(rateLimited.code).toBe("RATE_LIMITED");
    expect(rateLimited.status).toBe(429);
    expect(rateLimited.retryable).toBe(true);

    const invalid = new ConnectorError("CONFIG_INVALID", "bad config");
    expect(invalid.retryable).toBe(false);
  });

  it("builds unsupported-capability errors", () => {
    expect(ConnectorError.unsupported("deploy.apps.deploy")).toMatchObject({
      code: "CAPABILITY_UNSUPPORTED",
    });
  });
});
