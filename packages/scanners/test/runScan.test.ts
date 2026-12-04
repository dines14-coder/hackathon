import { describe, expect, it, vi } from "vitest";
import type { RunCliOptions, RunCliResult } from "../src/runner";
import { runScan } from "../src/runScan";

const SEMGREP_SARIF = JSON.stringify({
  version: "2.1.0",
  runs: [
    {
      results: [
        {
          ruleId: "semgrep.xss",
          level: "error",
          message: { text: "Reflected XSS" },
          locations: [
            {
              physicalLocation: {
                artifactLocation: { uri: "src/app.ts" },
                region: { startLine: 9 },
              },
            },
          ],
        },
      ],
    },
  ],
});

const GITLEAKS_REPORT = JSON.stringify([
  {
    Description: "AWS Access Key",
    RuleID: "aws-access-key",
    File: "terraform.tfvars",
    StartLine: 1,
    Commit: "deadbeef",
    Entropy: 4.5,
    Match: "aws_access_key = \"AKIAFAKEFAKEFAKEKEY123\"",
    Secret: "AKIAFAKEFAKEFAKEKEY123",
  },
]);

function fakeResult(overrides: Partial<RunCliResult> = {}): RunCliResult {
  return {
    exitCode: 0,
    stdout: "",
    stderr: "",
    timedOut: false,
    truncated: false,
    ...overrides,
  };
}

describe("runScan outcome mapping (B1)", () => {
  it("returns COMPLETED with parsed Semgrep findings on exit 0", async () => {
    const runCli = vi.fn(async () => fakeResult({ stdout: SEMGREP_SARIF }));
    const result = await runScan(
      { scanner: "SEMGREP_SAST", targetPath: "C:\\work\\t" },
      { runCli },
    );
    expect(result.outcome).toBe("COMPLETED");
    expect(result.exitCode).toBe(0);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].ruleId).toBe("semgrep.xss");
    expect(result.findings[0].severity).toBe("HIGH");
    expect(result.errorMessage).toBeUndefined();
  });

  it("treats exit 1 as findings-present, still COMPLETED", async () => {
    const runCli = vi.fn(async () =>
      fakeResult({ exitCode: 1, stdout: SEMGREP_SARIF }),
    );
    const result = await runScan(
      { scanner: "SEMGREP_SAST", targetPath: "C:\\work\\t" },
      { runCli },
    );
    expect(result.outcome).toBe("COMPLETED");
    expect(result.exitCode).toBe(1);
  });

  it("maps scanner failure exit codes to FAILED with the stderr detail", async () => {
    const runCli = vi.fn(async () =>
      fakeResult({ exitCode: 2, stderr: "invalid rules config" }),
    );
    const result = await runScan(
      { scanner: "TRIVY", targetPath: "C:\\work\\t" },
      { runCli },
    );
    expect(result.outcome).toBe("FAILED");
    expect(result.findings).toEqual([]);
    expect(result.errorMessage).toContain("invalid rules config");
  });

  it("maps a killed process to TIMED_OUT", async () => {
    const runCli = vi.fn(async () =>
      fakeResult({ exitCode: null, timedOut: true }),
    );
    const result = await runScan(
      { scanner: "SEMGREP_SAST", targetPath: "C:\\work\\t" },
      { runCli },
    );
    expect(result.outcome).toBe("TIMED_OUT");
    expect(result.errorMessage).toContain("timeout");
  });

  it("maps truncated scanner output to INCOMPLETE (insufficient evidence)", async () => {
    const runCli = vi.fn(async () =>
      fakeResult({ stdout: SEMGREP_SARIF, truncated: true }),
    );
    const result = await runScan(
      { scanner: "SEMGREP_SAST", targetPath: "C:\\work\\t" },
      { runCli },
    );
    expect(result.outcome).toBe("INCOMPLETE");
    expect(result.truncated).toBe(true);
    // Parsed findings are still carried, but flagged as incomplete.
    expect(result.findings).toHaveLength(1);
  });

  it("maps unparseable output to FAILED", async () => {
    const runCli = vi.fn(async () => fakeResult({ stdout: "{not json" }));
    const result = await runScan(
      { scanner: "SEMGREP_SAST", targetPath: "C:\\work\\t" },
      { runCli },
    );
    expect(result.outcome).toBe("FAILED");
    expect(result.errorMessage).toContain("not valid JSON");
  });

  it("converts a runner configuration error into a FAILED summary", async () => {
    const runCli = vi.fn(async () => {
      throw new Error("scanner binary could not be started: semgrep");
    });
    const result = await runScan(
      { scanner: "SEMGREP_SAST", targetPath: "C:\\work\\t" },
      { runCli },
    );
    expect(result.outcome).toBe("FAILED");
    expect(result.exitCode).toBeNull();
    expect(result.errorMessage).toContain("could not be started");
  });

  it("redacts Gitleaks secret text end-to-end", async () => {
    const runCli = vi.fn(async () => fakeResult({ stdout: GITLEAKS_REPORT }));
    const result = await runScan(
      { scanner: "GITLEAKS", targetPath: "C:\\work\\t" },
      { runCli },
    );
    expect(result.outcome).toBe("COMPLETED");
    expect(result.findings).toHaveLength(1);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("AKIAFAKEFAKEFAKEKEY123");
    expect(serialized).not.toContain("aws_access_key");
    expect(result.findings[0].evidence).toContain("redacted");
  });

  it("passes timeout and output caps plus the binary override to the runner", async () => {
    const runCli = vi.fn(async (_opts: RunCliOptions): Promise<RunCliResult> =>
      fakeResult({}),
    );
    await runScan(
      {
        scanner: "TRIVY",
        targetPath: "C:\\work\\t",
        timeoutMs: 45_000,
        maxOutputBytes: 1_000_000,
      },
      { runCli, binaryPaths: { TRIVY: "/opt/bin/trivy-pinned" } },
    );
    expect(runCli).toHaveBeenCalledTimes(1);
    const opts = runCli.mock.calls[0][0];
    expect(opts.binaryPath).toBe("/opt/bin/trivy-pinned");
    expect(opts.timeoutMs).toBe(45_000);
    expect(opts.maxOutputBytes).toBe(1_000_000);
  });
});
