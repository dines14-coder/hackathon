import { describe, expect, it } from "vitest";
import type pino from "pino";
import { createLogger } from "../../logger";

/**
 * Phase 1.1 / 2.6 — secrets must never reach log output. Every sensitive
 * field (authorization headers, cookies, tokens, passwords, ciphertext) is
 * redacted to a placeholder before it leaves the process.
 */
function captureStream(): { lines: string[]; stream: pino.DestinationStream } {
  const lines: string[] = [];
  const stream = {
    write: (chunk: string) => {
      lines.push(chunk);
    },
  } as pino.DestinationStream;
  return { lines, stream };
}

describe("logger redaction", () => {
  it("redacts authorization headers and cookies", () => {
    const { lines, stream } = captureStream();
    const log = createLogger("info", stream);
    log.info(
      {
        req: {
          headers: {
            authorization: "Bearer super-secret-access-token",
            cookie: "pmrt=super-secret-refresh-token",
          },
        },
      },
      "request",
    );
    const out = lines.join("\n");
    expect(out).toContain("[REDACTED]");
    expect(out).not.toContain("super-secret-access-token");
    expect(out).not.toContain("super-secret-refresh-token");
  });

  it("redacts the bootstrap token header", () => {
    const { lines, stream } = captureStream();
    const log = createLogger("info", stream);
    log.info(
      { req: { headers: { "x-bootstrap-token": "bootstrap-secret-token" } } },
      "request",
    );
    const out = lines.join("\n");
    expect(out).toContain("[REDACTED]");
    expect(out).not.toContain("bootstrap-secret-token");
  });

  it("redacts password, token and ciphertext fields anywhere in a record", () => {
    const { lines, stream } = captureStream();
    const log = createLogger("info", stream);
    log.info(
      {
        password: "hunter2-secret",
        passwordHash: "hash-of-secret",
        accessToken: "access-secret",
        refreshToken: "refresh-secret",
        csrfToken: "csrf-secret",
        tokenHash: "tokenhash-secret",
        ciphertext: "encrypted-secret",
        authTag: "authtag-secret",
        iv: "iv-secret",
        masterKeyHex: "masterkey-secret",
      },
      "secret spill check",
    );
    const out = lines.join("\n");
    expect(out).not.toContain("hunter2-secret");
    expect(out).not.toContain("hash-of-secret");
    expect(out).not.toContain("access-secret");
    expect(out).not.toContain("refresh-secret");
    expect(out).not.toContain("csrf-secret");
    expect(out).not.toContain("tokenhash-secret");
    expect(out).not.toContain("encrypted-secret");
    expect(out).not.toContain("authtag-secret");
    expect(out).not.toContain("iv-secret");
    expect(out).not.toContain("masterkey-secret");
    expect(out).toContain("[REDACTED]");
  });

  it("leaves non-sensitive fields untouched", () => {
    const { lines, stream } = captureStream();
    const log = createLogger("info", stream);
    log.info({ action: "project.created", resourceId: "project_123" }, "audit");
    const out = lines.join("\n");
    expect(out).toContain("project.created");
    expect(out).toContain("project_123");
  });
});
