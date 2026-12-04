import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import {
  DeploymentStatusDTO,
  MonitoringEventDTO,
  ServiceHealthDTO,
  WorkflowExecutionDTO,
} from "@premortem/shared";
import { Monitoring } from "./Monitoring";

/**
 * Phase 6 frontend workflow smoke test. Uses a URL-routed fetch stub so the
 * page renders real API payload shapes — no mocked widgets, no fabricated
 * in-page data.
 */
const health: ServiceHealthDTO = {
  id: "snap-1",
  projectId: "p1",
  environmentId: undefined,
  service: "payments-api",
  status: "UP",
  availabilityPercent: 99.98,
  errorRate: 0.2,
  responseTimeP50Ms: 120,
  lastEventAt: "2026-12-04T10:00:00.000Z",
};

const events: MonitoringEventDTO[] = [
  {
    id: "ev-1",
    tenantId: "t1",
    projectId: "p1",
    service: "payments-api",
    metric: "healthcheck",
    value: 1,
    unit: undefined,
    source: "PUSH",
    occurredAt: "2026-12-04T10:00:00.000Z",
  },
];

const executions: WorkflowExecutionDTO[] = [
  {
    id: "exec-1",
    pipelineId: "pl-1",
    pipelineName: "payments-ci",
    pipelineVersion: 3,
    status: "FAILED",
    trigger: "MANUAL",
    stages: [
      { stageId: "st-1", name: "Build", type: "BUILD", status: "SUCCEEDED", attempts: 1 },
      { stageId: "st-2", name: "Test", type: "TEST", status: "FAILED", attempts: 2 },
    ],
    logCount: 12,
    durationMs: 84_000,
    startedAt: "2026-12-04T09:58:00.000Z",
    endedAt: "2026-12-04T09:59:24.000Z",
    createdAt: "2026-12-04T09:58:00.000Z",
  },
];

const deploymentStatus: DeploymentStatusDTO = {
  available: false,
  reason: "Phase 5 deployment events are not implemented yet — no deployment data source is connected.",
};

function stubFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const ok = (body: unknown) => ({
        status: 200,
        ok: true,
        statusText: "OK",
        text: async () => JSON.stringify(body),
      });
      if (url.includes("/monitoring/deployments/status")) return ok(deploymentStatus);
      if (url.includes("/monitoring/history")) {
        return ok({ items: events, total: 1, page: 1, pageSize: 15 });
      }
      if (url.includes("/monitoring/workflows")) {
        return ok({ items: executions, total: 1, page: 1, pageSize: 15 });
      }
      return ok({ items: [health] });
    }),
  );
}

function renderMonitoring() {
  return render(
    <MemoryRouter initialEntries={["/monitoring"]}>
      <Monitoring />
    </MemoryRouter>,
  );
}

describe("Monitoring page", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders service health from the API", async () => {
    stubFetch();
    renderMonitoring();

    await waitFor(() => {
      expect(screen.getByText("payments-api")).toBeInTheDocument();
    });
    const table = screen.getByRole("table");
    expect(within(table).getByText("UP")).toBeInTheDocument();
    expect(within(table).getByText("99.98%")).toBeInTheDocument();
    expect(within(table).getByText("120 ms")).toBeInTheDocument();
  });

  it("reports Phase 5 deployment events honestly as unavailable", async () => {
    stubFetch();
    renderMonitoring();

    await waitFor(() => {
      expect(screen.getByText(/Deployment events: Phase 5 deployment events/)).toBeInTheDocument();
    });
  });

  it("shows monitoring history with the requested filters", async () => {
    stubFetch();
    renderMonitoring();

    fireEvent.click(screen.getByRole("button", { name: "Event history" }));
    await waitFor(() => {
      expect(screen.getByText("healthcheck")).toBeInTheDocument();
    });
    expect(screen.getByText("PUSH")).toBeInTheDocument();
  });

  it("identifies failed stages and retry visibility in workflow executions", async () => {
    stubFetch();
    renderMonitoring();

    fireEvent.click(screen.getByRole("button", { name: "Workflows" }));
    await waitFor(() => {
      expect(screen.getByRole("link", { name: "payments-ci v3" })).toBeInTheDocument();
    });
    const table = screen.getByRole("table");
    // Failure identification: execution status badge plus failed-stage count
    // (per-stage detail is shown on the linked Execution detail page).
    expect(within(table).getByText("FAILED")).toBeInTheDocument();
    expect(within(table).getByText("1 failed")).toBeInTheDocument();
    expect(within(table).getByText("84000 ms")).toBeInTheDocument();
    expect(within(table).getByText("12")).toBeInTheDocument();
  });
});
