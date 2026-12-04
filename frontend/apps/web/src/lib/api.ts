/**
 * Thin fetch wrapper for the Pre-Mortem AI API.
 *
 * Security model:
 * - Access tokens live in memory only — never in localStorage/sessionStorage.
 * - The CSRF double-submit token is kept in sessionStorage (per tab) so a page
 *   reload can restore the session through the httpOnly refresh cookie. The
 *   CSRF token is not a bearer credential and is useless without the cookie.
 * - Sends cookies (the httpOnly refresh cookie) with every request.
 * - On 401 with a known CSRF token, tries a single silent refresh
 *   (double-submit CSRF header) and replays the original request once.
 * - Explicit sign-outs are broadcast to sibling tabs (BroadcastChannel) so
 *   logging out in one tab clears the in-memory session everywhere.
 */

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const BASE: string =
  (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? "/api/v1";

export interface AuthPayload {
  user: {
    id: string;
    email: string;
    name: string;
    status: string;
    role: string;
    permissions: string[];
    tenantId: string;
    tenantName: string;
  };
  accessToken: string;
  csrfToken: string;
  expiresInSeconds: number;
  tenants: { id: string; name: string }[];
}

const CSRF_TOKEN_KEY = "pmrt.csrfToken";
const SIGNED_OUT_EVENT = "pmrt.signed-out";

/** In-memory only — the access token never touches any storage API. */
let accessToken: string | null = null;
let csrfToken: string | null = null;

const channel: BroadcastChannel | null =
  typeof BroadcastChannel !== "undefined"
    ? new BroadcastChannel("pmrt.session")
    : null;

function readStoredCsrf(): string | null {
  try {
    return sessionStorage.getItem(CSRF_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function getAccessToken(): string | null {
  return accessToken;
}

export function getCsrfToken(): string | null {
  return csrfToken ?? readStoredCsrf();
}

export function storeTokens(nextAccessToken: string, nextCsrfToken: string): void {
  accessToken = nextAccessToken;
  csrfToken = nextCsrfToken;
  try {
    sessionStorage.setItem(CSRF_TOKEN_KEY, nextCsrfToken);
  } catch {
    /* storage unavailable — the CSRF token stays in memory for this tab */
  }
}

/**
 * Clears the in-memory session. When `broadcast` is set (explicit logout),
 * sibling tabs are told to drop their sessions too.
 */
export function clearTokens(broadcast = false): void {
  accessToken = null;
  csrfToken = null;
  try {
    sessionStorage.removeItem(CSRF_TOKEN_KEY);
  } catch {
    /* ignore */
  }
  if (broadcast) {
    try {
      channel?.postMessage(SIGNED_OUT_EVENT);
    } catch {
      /* ignore */
    }
  }
}

/** Subscribes to cross-tab sign-outs. Returns an unsubscribe function. */
export function onSignedOut(listener: () => void): () => void {
  const handler = (event: MessageEvent) => {
    if (event.data === SIGNED_OUT_EVENT) listener();
  };
  channel?.addEventListener("message", handler);
  return () => channel?.removeEventListener("message", handler);
}

/**
 * True when a CSRF token is persisted, i.e. a refresh cookie *may* exist and
 * a reload could restore the session. Used by the AuthProvider on boot.
 */
export function hasPersistedSession(): boolean {
  return getCsrfToken() !== null;
}

let refreshInFlight: Promise<boolean> | null = null;

/** Single-flight silent refresh using the httpOnly cookie + CSRF double-submit. */
export function refreshSession(): Promise<boolean> {
  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      try {
        const csrf = getCsrfToken();
        if (!csrf) return false;
        const res = await fetch(`${BASE}/auth/refresh`, {
          method: "POST",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": csrf,
          },
        });
        if (!res.ok) {
          clearTokens();
          return false;
        }
        const body = (await res.json()) as {
          accessToken: string;
          csrfToken: string;
        };
        storeTokens(body.accessToken, body.csrfToken);
        return true;
      } catch {
        return false;
      } finally {
        setTimeout(() => {
          refreshInFlight = null;
        }, 0);
      }
    })();
  }
  return refreshInFlight;
}

export async function apiFetch<T>(
  path: string,
  init: RequestInit = {},
  attempt = 0,
): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body) headers.set("Content-Type", "application/json");
  if (accessToken) {
    headers.set("Authorization", `Bearer ${accessToken}`);
  }

  let res = await fetch(`${BASE}${path}`, {
    ...init,
    headers,
    credentials: "include",
  });

  // One silent refresh attempt for expired access tokens.
  if (res.status === 401 && attempt === 0 && getCsrfToken()) {
    const refreshed = await refreshSession();
    if (refreshed) return apiFetch<T>(path, init, attempt + 1);
  }

  if (res.status === 204) return undefined as T;

  const text = await res.text();
  const body = text ? (JSON.parse(text) as unknown) : null;
  if (!res.ok) {
    const err = (body as { error?: { code?: string; message?: string; details?: unknown } })
      ?.error;
    throw new ApiError(
      res.status,
      err?.code ?? "UNKNOWN_ERROR",
      err?.message ?? res.statusText,
      err?.details,
    );
  }
  return body as T;
}
