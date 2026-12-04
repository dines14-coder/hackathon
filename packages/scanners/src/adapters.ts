import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ScanRequest, ScannerKind } from "@premortem/connectors";

/**
 * Fixed argv builders for each scanner.
 *
 * Every flag here is hardcoded platform configuration: no user-supplied
 * parameter (rule packs, arbitrary flags, remote config URLs, …) can flow
 * into the command line. The only runtime input is `targetPath`, which scan
 * workers derive from server-controlled checkout directories.
 */

export interface BuiltScanCommand {
  args: string[];
  /** Report file for scanners that emit to disk (Gitleaks); undefined = stdout. */
  outputFile?: string;
}

const MAX_TARGET_ARG_BYTES = 4_096;

function assertSafeTarget(targetPath: string): void {
  if (Buffer.byteLength(targetPath, "utf8") > MAX_TARGET_ARG_BYTES) {
    throw new Error("targetPath exceeds the maximum argument length");
  }
}

export function buildScannerCommand(
  kind: ScannerKind,
  request: ScanRequest,
): BuiltScanCommand {
  assertSafeTarget(request.targetPath);
  switch (kind) {
    case "SEMGREP_SAST":
      return {
        args: [
          "scan",
          "--sarif",
          "--config",
          "auto",
          // Without --error, Semgrep exits 0 when the only findings are
          // warning-severity rules — "0 = clean" would be a lie in audit
          // trails. --error makes exit 1 mean "findings present" for every
          // severity, matching the contract in isFindingExitCode.
          "--error",
          "--quiet",
          "--disable-version-check",
          request.targetPath,
        ],
      };
    case "TRIVY":
      return {
        args: [
          "fs",
          "--scanners",
          "vuln,misconfig",
          "--format",
          "json",
          "--exit-code",
          "1",
          "--quiet",
          "--no-progress",
          request.targetPath,
        ],
      };
    case "GITLEAKS": {
      // Gitleaks writes its JSON report to disk; stdout carries human output.
      // The same freshly generated path is used for argv and read-back.
      const reportPath = gitleaksReportPath();
      return {
        args: [
          "detect",
          // `--no-git` scans the checked-out tree as plain files. Without it
          // Gitleaks requires a git repository and, on a non-git directory,
          // exits 0 with "no leaks found" after refusing to scan — a silent
          // false-clean. The pipeline semantics are "scan this commit's
          // tree", which is exactly what --no-git does (no history noise).
          "--no-git",
          "--source",
          request.targetPath,
          "--report-format",
          "json",
          "--report-path",
          reportPath,
        ],
        outputFile: reportPath,
      };
    }
  }
}

/**
 * Gitleaks report path — a fresh temp file per process, never derived from
 * user input. `buildScannerCommand` shares this so argv and read-back agree.
 */
export function gitleaksReportPath(): string {
  return join(
    tmpdir(),
    `premortem-gitleaks-${process.pid}-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2, 8)}.json`,
  );
}

/**
 * Exit-code interpretation per scanner. Every listed scanner treats
 * exit code 0 as "scan completed, no findings" and 1 as "scan completed,
 * findings present"; anything higher is a scanner failure.
 */
export function isFindingExitCode(exitCode: number): boolean {
  return exitCode === 1;
}

export function isFailureExitCode(exitCode: number): boolean {
  return exitCode >= 2;
}
