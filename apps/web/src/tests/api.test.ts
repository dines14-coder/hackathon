import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, apiFetch, clearTokens } from "../lib/api";

function fakeResponse(status: number, body: unknown): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    statusText: status === 401 ? "Unauthorized" : "OK",
    text: async () => (body === null ? "" : JSON.stringify(body)),
  } as Response;
}

describe("apiFetch", () => {
  beforeEach(() => {
    clearTokens();
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns the parsed body for 2xx responses", async () => {
    const fetchMock = vi.mocked(fetch).mockResolvedValue(
      fakeResponse(200, { items: [{ id: "p1" }], total: 1 }),
    );
    const result = await apiFetch<{ items: { id: string }[]; total: number }>("/projects");
    expect(result.total).toBe(1);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/projects"),
      expect.objectContaining({ credentials: "include" }),
    );
  });

  it("resolves undefined for 204 responses", async () => {
    vi.mocked(fetch).mockResolvedValue(fakeResponse(204, null));
    await expect(apiFetch("/projects/p1", { method: "DELETE" })).resolves.toBeUndefined();
  });

  it("throws ApiError with code and message from the error body", async () => {
    vi.mocked(fetch).mockResolvedValue(
      fakeResponse(401, { error: { code: "TOKEN_EXPIRED", message: "Access token expired" } }),
    );
    await expect(apiFetch("/me")).rejects.toMatchObject({
      status: 401,
      code: "TOKEN_EXPIRED",
      message: "Access token expired",
    });
  });

  it("falls back to UNKNOWN_ERROR when the body has no error object", async () => {
    vi.mocked(fetch).mockResolvedValue(fakeResponse(500, "boom"));
    const err = await apiFetch("/me").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 500, code: "UNKNOWN_ERROR" });
  });

  it("does not attempt a silent refresh without a CSRF token", async () => {
    const fetchMock = vi
      .mocked(fetch)
      .mockResolvedValue(fakeResponse(401, { error: { code: "TOKEN_EXPIRED" } }));
    await expect(apiFetch("/me")).rejects.toBeInstanceOf(ApiError);
    // Exactly one request: the original. No refresh round-trip.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
