/** Display helpers for pipeline executions (Phase 2 Task 4 — execution dashboard). */

import type { ExecutionStatus, ExecutionTrigger } from "@premortem/shared";

export const EXECUTION_STATUS_LABELS: Record<ExecutionStatus, string> = {
  PENDING: "Pending",
  RUNNING: "Running",
  CANCELLING: "Cancelling",
  SUCCEEDED: "Succeeded",
  FAILED: "Failed",
  CANCELLED: "Cancelled",
  UNKNOWN: "Unknown",
  SKIPPED: "Skipped",
};

export const EXECUTION_STATUS_TONES: Record<
  ExecutionStatus,
  "neutral" | "success" | "danger" | "warning" | "info"
> = {
  PENDING: "neutral",
  RUNNING: "info",
  CANCELLING: "warning",
  SUCCEEDED: "success",
  FAILED: "danger",
  CANCELLED: "warning",
  UNKNOWN: "neutral",
  SKIPPED: "neutral",
};

export const EXECUTION_TRIGGER_LABELS: Record<ExecutionTrigger, string> = {
  MANUAL: "Manual",
  PIPELINE_WEBHOOK: "Pipeline webhook",
  SCM_WEBHOOK: "SCM webhook",
  SCHEDULE: "Schedule",
  API: "API",
};

/** Statuses that will never change again — sync/cancel no longer apply. */
export const TERMINAL_EXECUTION_STATUSES: ExecutionStatus[] = [
  "SUCCEEDED",
  "FAILED",
  "CANCELLED",
  "UNKNOWN",
];

export function isTerminalExecution(status: ExecutionStatus): boolean {
  return TERMINAL_EXECUTION_STATUSES.includes(status);
}
