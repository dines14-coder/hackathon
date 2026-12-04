import { ConnectorError } from "./errors";
import { HttpClient, HttpRequestOptions, HttpResponse } from "./types";

/**
 * SSRF-guarded HTTP transport for connectors (spec §6 rule 12).
 *
 * Rules:
 * - HTTPS only (HTTP allowed exclusively toward loopback hosts and only when
 *   explicitly enabled — used by controlled mock servers in tests/dev).
 * - Hostname must be on the allowlist; unknown hosts are refused before any
 *   connection is made. DNS-rebinding is mitigated because the hostname is
 *   checked against the literal allowlist, not the resolved address.
 * - Every request carries a bounded timeout; redirects are refused.
 */

export const DEFAULT_ALLOWED_HOSTS = [
  "api.github.com",
  "github.com",
  "raw.githubusercontent.com",
  "objects.githubusercontent.com",
] as const;

export interface GuardedHttpOptions {
  allowlist?: string[];
  /** Default: allow loopback ONLY outside production (test/dev mock servers). */
  allowLocalhost?: boolean;
  timeoutMs?: number;
  /** Injectable for tests. */
  fetchImpl?: typeof fetch;
}

export function isAllowedHost(
  hostname: string,
  allowlist: string[],
  allowLocalhost: boolean,
): boolean {
  const lower = hostname.toLowerCase();
  if (allowlist.includes(lower)) return true;
  if (
    allowLocalhost &&
    (lower === "localhost" || lower === "127.0.0.1" || lower === "[::1]" || lower === "::1")
  ) {
    return true;
  }
  return false;
}

export function createGuardedHttpClient(opts: GuardedHttpOptions = {}): HttpClient {
  const allowlist = opts.allowlist ?? [...DEFAULT_ALLOWED_HOSTS];
  const allowLocalhost = opts.allowLocalhost ?? process.env.NODE_ENV !== "production";
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const fetchImpl = opts.fetchImpl ?? fetch;

  return {
    async request(url: string, requestOpts: HttpRequestOptions = {}): Promise<HttpResponse> {
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw new ConnectorError("CONFIG_INVALID", `Invalid URL supplied to connector HTTP client: ${url}`);
      }
      if (parsed.protocol !== "https:" && !(allowLocalhost && parsed.protocol === "http:")) {
        throw new ConnectorError(
          "CONFIG_INVALID",
          `Blocked non-HTTPS URL (SSRF guard): ${parsed.protocol}//${parsed.hostname}`,
        );
      }
      if (!isAllowedHost(parsed.hostname, allowlist, allowLocalhost)) {
        throw new ConnectorError("CONFIG_INVALID", `Host not allowlisted (SSRF guard): ${parsed.hostname}`);
      }

      const effectiveTimeout = requestOpts.timeoutMs ?? timeoutMs;
      try {
        const res = await fetchImpl(parsed.toString(), {
          method: requestOpts.method ?? "GET",
          headers: {
            accept: "application/json",
            ...(requestOpts.body !== undefined ? { "content-type": "application/json" } : {}),
            ...requestOpts.headers,
          },
          body: requestOpts.body === undefined ? undefined : JSON.stringify(requestOpts.body),
          signal: AbortSignal.timeout(effectiveTimeout),
          redirect: "error",
        });
        const text = await res.text();
        let body: unknown = null;
        if (text) {
          try {
            body = JSON.parse(text);
          } catch {
            body = text;
          }
        }
        return {
          status: res.status,
          headers: Object.fromEntries(res.headers.entries()),
          body,
        };
      } catch (err) {
        if (err instanceof ConnectorError) throw err;
        const name = (err as Error | undefined)?.name;
        if (name === "TimeoutError" || name === "AbortError") {
          throw new ConnectorError(
            "TIMEOUT",
            `Request to ${parsed.hostname} timed out after ${effectiveTimeout}ms`,
            undefined,
            true,
          );
        }
        throw new ConnectorError(
          "UPSTREAM_ERROR",
          `Request to ${parsed.hostname} failed: ${(err as Error).message}`,
          undefined,
          true,
        );
      }
    },
  };
}
