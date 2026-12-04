import { describe, expect, it } from "vitest";
import type { ScanRequest } from "@premortem/connectors";
import { buildScannerCommand } from "../src/adapters";

const request = (overrides: Partial<ScanRequest> = {}): ScanRequest => ({
  scanner: "SEMGREP_SAST",
  targetPath: "C:\\work\\checkouts\\tenant-1",
  ...overrides,
});

describe("scanner argv construction (B1/B9)", () => {
  it("builds fixed Semgrep args with the target last", () => {
    const cmd = buildScannerCommand("SEMGREP_SAST", request());
    expect(cmd.args).toEqual([
      "scan",
      "--sarif",
      "--config",
      "auto",
      "--error",
      "--quiet",
      "--disable-version-check",
      "C:\\work\\checkouts\\tenant-1",
    ]);
    expect(cmd.outputFile).toBeUndefined();
  });

  it("Semgrep uses --error so warning-severity findings still exit 1", () => {
    // Verified live (gap 9): without --error, Semgrep exits 0 when only
    // warning-severity rules (e.g. eval-detected) fire — exit 0 would read
    // as "clean" even though the SARIF carries findings.
    const cmd = buildScannerCommand("SEMGREP_SAST", request());
    expect(cmd.args).toContain("--error");
  });

  it("builds fixed Trivy args", () => {
    const cmd = buildScannerCommand("TRIVY", request({ scanner: "TRIVY" }));
    expect(cmd.args).toContain("fs");
    expect(cmd.args).toEqual(
      expect.arrayContaining(["--scanners", "vuln,misconfig", "--format", "json"]),
    );
    expect(cmd.args[cmd.args.length - 1]).toBe("C:\\work\\checkouts\\tenant-1");
  });

  it("Gitleaks writes to a fresh temp report file that argv and read-back share", () => {
    const a = buildScannerCommand("GITLEAKS", request({ scanner: "GITLEAKS" }));
    const b = buildScannerCommand("GITLEAKS", request({ scanner: "GITLEAKS" }));
    const reportArg = a.args[a.args.indexOf("--report-path") + 1];
    expect(reportArg).toBe(a.outputFile);
    expect(reportArg).toMatch(/premortem-gitleaks-.*\.json$/);
    // Each invocation gets its own file so concurrent scans never collide.
    expect(a.outputFile).not.toBe(b.outputFile);
  });

  it("Gitleaks scans the tree directly so a non-git source can never false-clean", () => {
    const cmd = buildScannerCommand("GITLEAKS", request({ scanner: "GITLEAKS" }));
    // Without --no-git, Gitleaks refuses to scan non-git directories and
    // exits 0 with "no leaks found" — a silent false-clean (gap 9 finding).
    expect(cmd.args).toContain("--no-git");
    expect(cmd.args[cmd.args.indexOf("--no-git") + 1]).toBe("--source");
  });

  it("rejects oversized target paths instead of passing them to the CLI", () => {
    expect(() =>
      buildScannerCommand("TRIVY", request({ targetPath: "x".repeat(5_000) })),
    ).toThrow(/exceeds the maximum argument length/);
  });

  it("never includes refs or commit SHAs in the command line", () => {
    const cmd = buildScannerCommand(
      "SEMGREP_SAST",
      request({ ref: "feature/$(rm -rf .)", commitSha: "abc; rm -rf /" }),
    );
    expect(JSON.stringify(cmd.args)).not.toContain("rm");
    expect(JSON.stringify(cmd.args)).not.toContain("feature");
  });
});
