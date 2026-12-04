import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { AuthProvider } from "../lib/auth";
import { SecurityOverview } from "./SecurityOverview";
import { SecurityFindings } from "./SecurityFindings";
import { SecurityFindingDetail } from "./SecurityFindingDetail";

/**
 * Security Command Center page tests (B4): the pages render real server
 * payloads through the standard apiFetch wrapper. Fetch is stubbed per test —
 * no page computes security data locally.
 */

const finding = {
  id: "finding-1",
  scanId: "scan-1",
  scanner: "TRIVY",
  ruleId: "CVE-2024-1234",
  severity: "HIGH",
  filePath: "package.json",
  line: 12,
  message: "vulnerable dependency",
  repository: "hemas/payments",
  status: "OPEN",
  firstSeenAt: "2026-12-01T10:00:00.000Z",
  lastSeenAt: "2026-12-01T10:00:00.000Z",
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
};

function stubFetch(body: unknown, ok = true, status = 200) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok,
      status,
      statusText: ok ? "OK" : "Error",
      text: async () => JSON.stringify(body),
    }),
  );
}

describe("Security pages", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders the overview from server metrics", async () => {
    stubFetch({
      totalFindings: 7,
      openFindings: 3,
      bySeverity: { CRITICAL: 2, HIGH: 1 },
      byStatus: { OPEN: 3 },
      recentScans: 4,
      activeScans: 1,
    });

    render(
      <MemoryRouter>
        <SecurityOverview />
      </MemoryRouter>,
    );

    expect(await screen.findByRole("heading", { name: "Security Command Center" })).toBeInTheDocument();
    expect(screen.getByText("Open findings")).toBeInTheDocument();
    expect(screen.getByText("7")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Browse findings" })).toHaveAttribute(
      "href",
      "/security/findings",
    );
  });

  it("lists findings with their severity and status", async () => {
    stubFetch({ items: [finding], page: 1, pageSize: 25, total: 1 });

    render(
      <MemoryRouter>
        <SecurityFindings />
      </MemoryRouter>,
    );

    expect(await screen.findByText("CVE-2024-1234")).toBeInTheDocument();
    const row = screen.getByText("CVE-2024-1234").closest("tr")!;
    expect(within(row).getByText("HIGH")).toBeInTheDocument();
    expect(within(row).getByText("OPEN")).toBeInTheDocument();
  });

  it("hides the lifecycle control from users without security:write", async () => {
    stubFetch(finding);

    render(
      <MemoryRouter initialEntries={["/security/findings/finding-1"]}>
        <AuthProvider>
          <Routes>
            <Route path="/security/findings/:findingId" element={<SecurityFindingDetail />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText("CVE-2024-1234")).toBeInTheDocument();
    expect(screen.queryByText("Update status")).not.toBeInTheDocument();
  });

  it("shows the API error when loading fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 403,
        statusText: "Forbidden",
        text: async () =>
          JSON.stringify({ error: { code: "FORBIDDEN", message: "Missing permission" } }),
      }),
    );

    render(
      <MemoryRouter>
        <SecurityOverview />
      </MemoryRouter>,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent("Missing permission");
  });
});
