import {
  FindingStatus,
  ScanOutcome,
  ScanSeverity,
  ScanStatus,
} from "@premortem/shared";
import { Badge } from "./ui";

/**
 * Shared badge mapping for the Security Command Center (B4). Tone decisions
 * live here so every security page renders statuses consistently.
 */

const SEVERITY_TONES: Record<
  ScanSeverity,
  "neutral" | "success" | "danger" | "warning" | "info"
> = {
  CRITICAL: "danger",
  HIGH: "danger",
  MEDIUM: "warning",
  LOW: "info",
  INFO: "neutral",
  UNKNOWN: "neutral",
};

const FINDING_STATUS_TONES: Record<
  FindingStatus,
  "neutral" | "success" | "danger" | "warning" | "info"
> = {
  OPEN: "danger",
  CONFIRMED: "warning",
  FIXED: "success",
  WONT_FIX: "neutral",
  FALSE_POSITIVE: "info",
};

const SCAN_STATUS_TONES: Record<
  ScanStatus,
  "neutral" | "success" | "danger" | "warning" | "info"
> = {
  PENDING: "neutral",
  RUNNING: "info",
  COMPLETED: "success",
  FAILED: "danger",
  TIMED_OUT: "warning",
  INCOMPLETE: "warning",
  CANCELLED: "neutral",
};

const OUTCOME_TONES: Record<
  ScanOutcome,
  "neutral" | "success" | "danger" | "warning" | "info"
> = {
  COMPLETED: "success",
  FAILED: "danger",
  TIMED_OUT: "warning",
  INCOMPLETE: "warning",
};

export function SeverityBadge({ severity }: { severity: ScanSeverity }) {
  return <Badge tone={SEVERITY_TONES[severity]}>{severity}</Badge>;
}

export function FindingStatusBadge({ status }: { status: FindingStatus }) {
  return <Badge tone={FINDING_STATUS_TONES[status]}>{status}</Badge>;
}

export function ScanStatusBadge({ status }: { status: ScanStatus }) {
  return <Badge tone={SCAN_STATUS_TONES[status]}>{status}</Badge>;
}

export function OutcomeBadge({ outcome }: { outcome: ScanOutcome }) {
  return <Badge tone={OUTCOME_TONES[outcome]}>{outcome}</Badge>;
}
