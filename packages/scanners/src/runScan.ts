import { unlink } from "node:fs/promises";
import {
  ConnectorError,
  parseGitleaksFindings,
  parseSarifFindings,
  parseTrivyFindings,
  SCAN_LIMITS,
  type ScanRequest,
  type ScanResultSummary,
  type ScannerFinding,
  type ScannerKind,
  type ScanOutcome,
} from "@premortem/connectors";
import { buildScannerCommand, isFailureExitCode } from "./adapters";
import { runCli, type RunCliOptions } from "./runner";

/**
 * Runs one scanner against a checkout and returns a normalized, redacted
 * result summary. Executes ONLY inside scan workers — never in the API
 * server process.
 *
 * Outcome semantics (consumed by policy evaluation in B6):
 * - COMPLETED  — scanner finished; findings (possibly zero) are trustworthy.
 * - FAILED     — scanner errored (bad config, unparseable output, …).
 * - TIMED_OUT  — scanner exceeded its wall-clock limit and was killed.
 * - INCOMPLETE — scanner ran but its output was truncated: results exist but
 *                cannot be trusted as complete (insufficient evidence).
 */

export interface ScanDeps {
  /** Injectable CLI runner (tests substitute fakes; production uses runCli). */
  runCli?: (opts: RunCliOptions) => ReturnType<typeof runCli>;
  /** Binary path overrides, e.g. for pinned tool versions on the worker. */
  binaryPaths?: Partial<Record<ScannerKind, string>>;
}

type Parser = (text: string) => { findings: ScannerFinding[]; truncated: boolean };

const PARSERS: Record<ScannerKind, Parser> = {
  SEMGREP_SAST: parseSarifFindings,
  TRIVY: parseTrivyFindings,
  GITLEAKS: parseGitleaksFindings,
};

const SCANNER_LABELS: Record<ScannerKind, string> = {
  SEMGREP_SAST: "Semgrep",
  TRIVY: "Trivy",
  GITLEAKS: "Gitleaks",
};

const MAX_ERROR_MESSAGE_CHARS = 1_000;

function truncateMessage(message: string): string {
  if (message.length <= MAX_ERROR_MESSAGE_CHARS) return message;
  return `${message.slice(0, MAX_ERROR_MESSAGE_CHARS)}… [truncated]`;
}

function summary(
  request: ScanRequest,
  outcome: ScanOutcome,
  startedAt: Date,
  finishedAt: Date,
  exitCode: number | null,
  findings: ScannerFinding[],
  truncated: boolean,
  errorMessage?: string,
): ScanResultSummary {
  return {
    scanner: request.scanner,
    outcome,
    exitCode,
    startedAt,
    finishedAt,
    durationMs: finishedAt.getTime() - startedAt.getTime(),
    findings,
    truncated,
    errorMessage: errorMessage ? truncateMessage(errorMessage) : undefined,
  };
}

export async function runScan(
  request: ScanRequest,
  deps: ScanDeps = {},
): Promise<ScanResultSummary> {
  const startedAt = new Date();
  const command = buildScannerCommand(request.scanner, request);
  const runner = deps.runCli ?? runCli;
  const binaryPath =
    deps.binaryPaths?.[request.scanner] ?? defaultBinary(request.scanner);

  const cliOptions: RunCliOptions = {
    binaryPath,
    args: command.args,
    timeoutMs: request.timeoutMs ?? SCAN_LIMITS.DEFAULT_TIMEOUT_MS,
    maxOutputBytes: request.maxOutputBytes ?? SCAN_LIMITS.DEFAULT_MAX_OUTPUT_BYTES,
    outputFile: command.outputFile,
  };

  try {
    const result = await runner(cliOptions);
    const finished = new Date();

    if (result.timedOut) {
      return summary(
        request,
        "TIMED_OUT",
        startedAt,
        finished,
        result.exitCode,
        [],
        false,
        `scanner exceeded the ${cliOptions.timeoutMs}ms timeout and was killed`,
      );
    }

    if (isFailureExitCode(result.exitCode ?? 2)) {
      const detail = result.stderr.trim() || `exit code ${result.exitCode}`;
      return summary(
        request,
        "FAILED",
        startedAt,
        finished,
        result.exitCode,
        [],
        false,
        `scanner failed: ${detail}`,
      );
    }

    // Exit code 0 (clean) or 1 (findings found): parse the report.
    try {
      const parsed = PARSERS[request.scanner](result.stdout);
      const outcome: ScanOutcome = parsed.truncated || result.truncated
        ? "INCOMPLETE"
        : "COMPLETED";
      return summary(
        request,
        outcome,
        startedAt,
        finished,
        result.exitCode,
        parsed.findings,
        parsed.truncated || result.truncated,
        parsed.truncated || result.truncated
          ? "scanner output exceeded the configured limits; results are incomplete"
          : undefined,
      );
    } catch (err) {
      return summary(
        request,
        "FAILED",
        startedAt,
        finished,
        result.exitCode,
        [],
        false,
        err instanceof ConnectorError
          ? err.message
          : `unparseable ${SCANNER_LABELS[request.scanner]} output`,
      );
    }
  } catch (err) {
    return summary(
      request,
      "FAILED",
      startedAt,
      new Date(),
      null,
      [],
      false,
      err instanceof ConnectorError
        ? err.message
        : err instanceof Error
          ? err.message
          : "scanner invocation failed",
    );
  } finally {
    // Never leave report files behind on the worker filesystem.
    if (command.outputFile) {
      await unlink(command.outputFile).catch(() => undefined);
    }
  }
}

function defaultBinary(kind: ScannerKind): string {
  switch (kind) {
    case "SEMGREP_SAST":
      return "semgrep";
    case "TRIVY":
      return "trivy";
    case "GITLEAKS":
      return "gitleaks";
  }
}
