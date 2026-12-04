/**
 * Scanner SDK types — the contract between scan adapters, scan workers and
 * the Security Command Center. Scanners execute in isolated workers (never
 * inside the API server); these types describe requests and the normalized,
 * redacted results the workers hand back for findings ingestion.
 *
 * The enum sets (kinds/severities/outcomes) are defined in @premortem/shared
 * so the API and web client can consume them without this package.
 */

export { SCANNER_KINDS, SCAN_SEVERITIES, SCAN_OUTCOMES } from "@premortem/shared";
export type {
  ScannerKind,
  ScanSeverity,
  ScanOutcome,
} from "@premortem/shared";

import type { ScannerKind, ScanSeverity, ScanOutcome } from "@premortem/shared";

/** Normalized finding emitted by a scanner adapter. No raw secrets ever live here. */
export interface ScannerFinding {
  /** Scanner-specific rule identifier, e.g. "semgrep.detect-js-sql-injection". */
  ruleId: string;
  severity: ScanSeverity;
  filePath?: string;
  line?: number;
  message?: string;
  /**
   * Supporting evidence. Secret scanners MUST redact the matched secret
   * before populating this field — the raw match never crosses the adapter.
   */
  evidence?: string;
  /** External reference (CVE link, rule documentation, …). */
  reference?: string;
  commitSha?: string;
}

/**
 * A scan request. Deliberately minimal: adapters construct their own argv
 * from fixed flags, so no user-supplied parameter can reach the shell.
 * `targetPath` is a worker-controlled checkout/workdir, never raw user input.
 */
export interface ScanRequest {
  scanner: ScannerKind;
  /** Absolute path to the already-checked-out source tree to scan. */
  targetPath: string;
  /** SCM ref (branch/tag) the checkout belongs to, for audit context. */
  ref?: string;
  /** Commit SHA the checkout is pinned to, for audit context. */
  commitSha?: string;
  timeoutMs?: number;
  /** Byte cap for scanner output (stdout/report file). */
  maxOutputBytes?: number;
}

export interface ScanResultSummary {
  scanner: ScannerKind;
  outcome: ScanOutcome;
  /** Raw process exit code when available; null on timeout/kill. */
  exitCode: number | null;
  startedAt: Date;
  finishedAt: Date;
  durationMs: number;
  findings: ScannerFinding[];
  /** True when the scanner output exceeded the size cap or the findings cap. */
  truncated: boolean;
  errorMessage?: string;
}

/** Operational limits shared by adapters and workers (B9 controls). */
export const SCAN_LIMITS = {
  /** Default per-scan wall-clock timeout. */
  DEFAULT_TIMEOUT_MS: 15 * 60 * 1000,
  /** Default cap on scanner output bytes (stdout or report file). */
  DEFAULT_MAX_OUTPUT_BYTES: 16 * 1024 * 1024,
  /** Maximum findings an adapter will normalize from one report. */
  MAX_FINDINGS: 10_000,
  /** Maximum characters retained per evidence snippet. */
  MAX_EVIDENCE_CHARS: 500,
} as const;
