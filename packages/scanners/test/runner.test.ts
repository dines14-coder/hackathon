import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { runCli } from "../src/runner";

/**
 * Real-process tests for the hardened CLI runner. The "scanner binaries"
 * here are the Node executable running controlled fixture scripts — the
 * mechanics under test (spawn, argv passing, exit codes, timeout kill,
 * byte caps, report-file read-back) are identical to production. Live
 * scanner binaries (semgrep/trivy/gitleaks) are intentionally NOT invoked
 * in tests; those runs are recorded as NOT TESTED.
 */

const fixturesDir = dirname(fileURLToPath(import.meta.url)) + "/fixtures";
const fixture = (name: string) => join(fixturesDir, name);

describe("runCli process mechanics", () => {
  it("captures stdout and exit code 0 from a real child process", async () => {
    const result = await runCli({
      binaryPath: process.execPath,
      args: [fixture("emit-json.mjs"), "hello-scanner"],
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("hello-scanner");
    expect(result.timedOut).toBe(false);
    expect(result.truncated).toBe(false);
  });

  it("captures non-zero exit codes and stderr", async () => {
    const result = await runCli({
      binaryPath: process.execPath,
      args: [fixture("fail.mjs"), "scanner exploded"],
    });
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("scanner exploded");
  });

  it("kills a hung child on timeout and reports timedOut", async () => {
    const started = Date.now();
    const result = await runCli({
      binaryPath: process.execPath,
      args: [fixture("sleep.mjs")],
      timeoutMs: 400,
    });
    expect(result.timedOut).toBe(true);
    expect(result.exitCode).toBeNull();
    expect(Date.now() - started).toBeLessThan(15_000);
  });

  it("rejects a missing binary with CONFIG_INVALID", async () => {
    await expect(
      runCli({ binaryPath: "definitely-not-a-real-binary-xyz", args: [] }),
    ).rejects.toMatchObject({
      code: "CONFIG_INVALID",
    });
  });

  it("caps oversized stdout and flags truncation", async () => {
    const result = await runCli({
      binaryPath: process.execPath,
      args: [fixture("bigout.mjs")],
      maxOutputBytes: 1_024,
    });
    expect(result.exitCode).toBe(0);
    expect(result.truncated).toBe(true);
    expect(result.stdout).toHaveLength(1_024);
  });

  it("reads the report file when outputFile is configured", async () => {
    const reportPath = join(
      fixturesDir,
      `report-${Date.now()}-${Math.random().toString(36).slice(2)}.json`,
    );
    try {
      const result = await runCli({
        binaryPath: process.execPath,
        args: [fixture("report.mjs"), '{"ok":true}', reportPath],
        outputFile: reportPath,
      });
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe('{"ok":true}');
      expect(result.truncated).toBe(false);
    } finally {
      if (existsSync(reportPath)) {
        await import("node:fs").then((fs) => fs.promises.unlink(reportPath));
      }
    }
  });

  it("fails with SCAN_OUTPUT_INVALID when the report file is missing", async () => {
    await expect(
      runCli({
        binaryPath: process.execPath,
        args: [fixture("emit-json.mjs"), "ignored"],
        outputFile: join(fixturesDir, "never-created.json"),
      }),
    ).rejects.toMatchObject({
      code: "SCAN_OUTPUT_INVALID",
    });
  });
});
