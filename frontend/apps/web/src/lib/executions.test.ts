import { describe, expect, it } from "vitest";
import { EXECUTION_STATUSES, EXECUTION_TRIGGERS } from "@premortem/shared";
import {
  EXECUTION_STATUS_LABELS,
  EXECUTION_STATUS_TONES,
  EXECUTION_TRIGGER_LABELS,
  TERMINAL_EXECUTION_STATUSES,
  isTerminalExecution,
} from "./executions";

describe("executions display helpers", () => {
  it("labels and tones cover every execution status", () => {
    for (const status of EXECUTION_STATUSES) {
      expect(EXECUTION_STATUS_LABELS[status]).toBeTruthy();
      expect(EXECUTION_STATUS_TONES[status]).toBeTruthy();
    }
  });

  it("labels every trigger kind", () => {
    for (const trigger of EXECUTION_TRIGGERS) {
      expect(EXECUTION_TRIGGER_LABELS[trigger]).toBeTruthy();
    }
  });

  it("treats exactly the terminal statuses as terminal", () => {
    expect(TERMINAL_EXECUTION_STATUSES.sort()).toEqual(
      ["SUCCEEDED", "FAILED", "CANCELLED", "UNKNOWN"].sort(),
    );
    for (const status of EXECUTION_STATUSES) {
      expect(isTerminalExecution(status)).toBe(TERMINAL_EXECUTION_STATUSES.includes(status));
    }
  });
});
