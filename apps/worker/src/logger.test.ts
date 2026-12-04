import { describe, expect, it } from "vitest";
import { Writable } from "node:stream";
import { createLogger } from "./logger";

/**
 * Gap 8 regression test: credential-shaped fields must never reach worker
 * log output — pino redaction mirrors the API logger's policy.
 */

function captureStream() {
  let output = "";
  const stream = new Writable({
    write(chunk: unknown, _encoding: string, cb: () => void) {
      output += String(chunk);
      cb();
    },
  });
  return { stream, getOutput: () => output };
}

describe("worker logger redaction (gap 8)", () => {
  it("redacts credential-shaped fields while keeping harmless fields", () => {
    const { stream, getOutput } = captureStream();
    const logger = createLogger("info", stream);

    logger.info(
      {
        token: "ghp_topsecret123",
        password: "hunter2",
        nested: { accessToken: "abc-secret", filePath: "src/main.ts" },
        scanId: "scan-1",
      },
      "scan finished",
    );

    const out = getOutput();
    expect(out).toContain("[REDACTED]");
    expect(out).not.toContain("ghp_topsecret123");
    expect(out).not.toContain("hunter2");
    expect(out).not.toContain("abc-secret");
    expect(out).toContain("scan-1");
    expect(out).toContain("src/main.ts");
  });
});
