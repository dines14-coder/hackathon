import { ConnectorError } from "../errors";
import { SCAN_LIMITS, ScannerFinding } from "./types";

/**
 * Parse helpers shared by scanner report adapters. All inputs are untrusted
 * scanner output: JSON parsing is guarded, evidence is length-capped and the
 * findings list is capped so one pathological report cannot exhaust memory.
 */

export function parseJsonObject(text: string, scanner: string): unknown {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (cause) {
    throw new ConnectorError(
      "SCAN_OUTPUT_INVALID",
      `${scanner} produced output that is not valid JSON`,
      undefined,
      false,
      { cause: cause instanceof Error ? cause.message : String(cause) },
    );
  }
  if (parsed === null || typeof parsed !== "object") {
    throw new ConnectorError(
      "SCAN_OUTPUT_INVALID",
      `${scanner} produced output with an unexpected JSON shape`,
    );
  }
  return parsed;
}

export function truncateEvidence(text: string): string {
  if (text.length <= SCAN_LIMITS.MAX_EVIDENCE_CHARS) return text;
  return `${text.slice(0, SCAN_LIMITS.MAX_EVIDENCE_CHARS)}… [truncated]`;
}

export function capFindings(findings: ScannerFinding[]): {
  findings: ScannerFinding[];
  truncated: boolean;
} {
  if (findings.length <= SCAN_LIMITS.MAX_FINDINGS) {
    return { findings, truncated: false };
  }
  return { findings: findings.slice(0, SCAN_LIMITS.MAX_FINDINGS), truncated: true };
}

export function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
