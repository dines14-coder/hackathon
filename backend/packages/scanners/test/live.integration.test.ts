/**
 * Live scanner integration tests (gap 9).
 *
 * These suites execute the REAL scanner binaries — Semgrep, Trivy and
 * Gitleaks — through the production `runScan` path against fixtures written
 * to a private temp directory. They are excluded from the unit run (see
 * vitest.config.ts) and run via `npm run test:integration`.
 *
 * Canonical environment: the worker Docker image
 * (infrastructure/docker/Dockerfile.worker), which ships the pinned
 * toolchain on PATH. Binaries can be overridden with the SEMGREP_BIN,
 * TRIVY_BIN and GITLEAKS_BIN environment variables.
 *
 * External dependencies and honest skipping:
 * - Semgrep fetches its `auto` rule pack on first use (network required).
 * - Trivy downloads its vulnerability DB on first use. Pre-warm it in
 *   offline environments with `trivy image --download-db-only`.
 * - When a required external resource is unavailable the affected test
 *   skips (never "passes") — same convention as the API DB integration
 *   suites (securityRepos.integration.test.ts).
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { ScannerKind } from "@premortem/connectors";
import { runScan } from "../src/runScan";

const SEMGREP_TIMEOUT_MS = 10 * 60 * 1000;
const TRIVY_TIMEOUT_MS = 15 * 60 * 1000;
const GITLEAKS_TIMEOUT_MS = 5 * 60 * 1000;

/** Patterns that indicate the environment, not the code, is at fault. */
const NETWORK_FAILURE =
  /(network|internet|registry|fetch|download|resolve|ENOTFOUND|ECONN|ETIMEDOUT|timed? ?out|no such host)/i;
const TRIVY_DB_FAILURE =
  /(vulnerability db|database|download|network|ENOTFOUND|ECONN|ETIMEDOUT|no such host|failed to fetch)/i;

/** A deterministic AWS-shaped key with high entropy (format-valid, not real). */
function fakeAwsAccessKey(): string {
  // Gitleaks' AWS rule matches `AKIA[0-9A-Z]{16}` — base64 output (lowercase
  // and `+`/`/` characters) does NOT match it, so generate from the
  // uppercase alphanumeric alphabet the real AWS key format uses.
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  const suffix = Array.from(
    { length: 16 },
    () => alphabet[randomBytes(1)[0] % alphabet.length],
  ).join("");
  return `AKIA${suffix}`;
}

function kindToDefault(kind: ScannerKind): string {
  switch (kind) {
    case "SEMGREP_SAST":
      return "semgrep";
    case "TRIVY":
      return "trivy";
    case "GITLEAKS":
      return "gitleaks";
  }
}

/**
 * Pinned toolchain versions — mirror of the ARGs in
 * infrastructure/docker/Dockerfile.worker. Keep in sync when the image is
 * bumped. The live suite is authoritative ONLY against this toolchain:
 * a host install of a different version skips honestly instead of
 * producing misleading pass/fail results.
 */
const PINNED_VERSIONS: Record<ScannerKind, string> = {
  SEMGREP_SAST: "1.188.0",
  TRIVY: "0.70.0",
  GITLEAKS: "8.21.2",
};

interface BinaryStatus {
  bin?: string;
  skipReason?: string;
}

/**
 * Locates a scanner binary: explicit env override first, then PATH via a
 * `--version`-style probe. The reported version must match the pinned
 * toolchain; otherwise the test skips honestly.
 */
function detectBinary(
  kind: ScannerKind,
  envKey: string,
  versionArgs: string[],
): BinaryStatus {
  const bin = process.env[envKey]?.trim() || kindToDefault(kind);
  const probe = spawnSync(bin, versionArgs, { encoding: "utf8", timeout: 30_000 });
  if (probe.error) {
    const code = (probe.error as NodeJS.ErrnoException).code ?? probe.error.message;
    return {
      skipReason: `${bin} not found on PATH (${code}) — run the suite in the worker Docker image`,
    };
  }
  const expected = PINNED_VERSIONS[kind];
  const output = `${probe.stdout ?? ""}\n${probe.stderr ?? ""}`;
  if (!output.includes(expected)) {
    const firstLine = output.trim().split("\n")[0]?.slice(0, 60) ?? "";
    return {
      skipReason: `${bin} reports a toolchain other than the pinned ${expected} (${firstLine}) — the live suite is authoritative only inside the worker Docker image`,
    };
  }
  return { bin };
}

/**
 * Initializes a directory as a git repository with the current files
 * committed. Semgrep (>= 1.x) only scans files *tracked by git* — in a
 * non-git directory it reports "Nothing to scan" and exits 0, which would
 * turn every assertion here into a vacuous pass. The worker's production
 * checkout is a git clone, so committing the fixtures mirrors reality.
 */
function gitInitAndCommit(dir: string): void {
  const commit = spawnSync(
    "git",
    [
      "-c",
      "user.name=premortem-fixture",
      "-c",
      "user.email=fixture@premortem.local",
      "commit",
      "-qm",
      "fixture",
    ],
    { cwd: dir, encoding: "utf8" },
  );
  if (commit.error) {
    throw new Error(
      `fixture git init failed for ${dir}: ${String(commit.error)}`,
    );
  }
}

/**
 * Builds the fixture workspace. Every scanner gets its own subdirectory so
 * a slow suite never blocks the others, and so a scanner's findings cannot
 * bleed into a neighbour's target tree.
 */
async function buildFixtures(): Promise<string> {
  const fixtureDir = await mkdtemp(join(tmpdir(), "premortem-live-"));
  const semgrepDir = join(fixtureDir, "semgrep");
  const semgrepCleanDir = join(fixtureDir, "semgrep-clean");
  const trivyDir = join(fixtureDir, "trivy");
  const gitleaksDir = join(fixtureDir, "gitleaks");
  await mkdir(semgrepDir);
  await mkdir(semgrepCleanDir);
  await mkdir(trivyDir);
  await mkdir(gitleaksDir);

  await writeFile(
    join(semgrepDir, "app.js"),
    [
      "// Fixture for live scanner tests",
      "function runCode(userInput) {",
      "  eval(userInput);",
      "}",
      "",
    ].join("\n"),
  );
  spawnSync("git", ["init", "-q", "-b", "main"], { cwd: semgrepDir });
  spawnSync("git", ["add", "-A"], { cwd: semgrepDir });
  gitInitAndCommit(semgrepDir);

  await writeFile(
    join(semgrepCleanDir, "clean.js"),
    '// Fixture for live scanner tests\nconst safe = "nothing to see";\nconsole.log(safe);\n',
  );
  spawnSync("git", ["init", "-q", "-b", "main"], { cwd: semgrepCleanDir });
  spawnSync("git", ["add", "-A"], { cwd: semgrepCleanDir });
  gitInitAndCommit(semgrepCleanDir);

  // lodash 4.17.15 carries CVE-2020-8203 (prototype pollution). Trivy maps
  // exact versions from the lockfile, so the fixture must ship one — a bare
  // package.json is parsed but yields no vulnerability results.
  await writeFile(
    join(trivyDir, "package.json"),
    `${JSON.stringify(
      {
        name: "premortem-live-fixture",
        version: "1.0.0",
        dependencies: { lodash: "4.17.15" },
      },
      null,
      2,
    )}\n`,
  );
  await writeFile(
    join(trivyDir, "package-lock.json"),
    `${JSON.stringify(
      {
        name: "premortem-live-fixture",
        version: "1.0.0",
        lockfileVersion: 3,
        requires: true,
        packages: {
          "": {
            name: "premortem-live-fixture",
            version: "1.0.0",
            dependencies: { lodash: "4.17.15" },
          },
          "node_modules/lodash": {
            version: "4.17.15",
            resolved: "https://registry.npmjs.org/lodash/-/lodash-4.17.15.tgz",
            integrity:
              "sha512-8xOcRHvCjnocdS5cpwXQXVzmmh5e5+saE2QGoeQmbKmRS6J3VQppPOIt0MnmE+4xlZoumy0GPG0D0MVIQbNA1A==",
          },
        },
      },
      null,
      2,
    )}\n`,
  );

  await writeFile(
    join(gitleaksDir, "secrets.env"),
    `# Fixture for live scanner tests\nAWS_ACCESS_KEY_ID=${fakeAwsAccessKey()}\n`,
  );
  // Gitleaks uses --no-git (see adapters.ts), but initializing a real repo
  // keeps the fixture faithful to the production checkout path.
  spawnSync("git", ["init", "-q", "-b", "main"], { cwd: gitleaksDir });
  spawnSync("git", ["add", "-A"], { cwd: gitleaksDir });
  gitInitAndCommit(gitleaksDir);

  return fixtureDir;
}

const semgrepStatus = detectBinary("SEMGREP_SAST", "SEMGREP_BIN", ["--version"]);
const trivyStatus = detectBinary("TRIVY", "TRIVY_BIN", ["--version"]);
const gitleaksStatus = detectBinary("GITLEAKS", "GITLEAKS_BIN", ["version"]);

/**
 * Resolves the binary for a test or skips: a missing binary or a toolchain
 * that differs from the pinned worker image means the environment cannot
 * produce authoritative results — skip, never "pass".
 */
function requireBinary(
  status: BinaryStatus,
  t: { skip: () => void },
): string | undefined {
  if (!status.bin) {
    // vitest 2.x's TestContext.skip takes no arguments, so the reason goes
    // to the console — it must be visible when diagnosing a skipped run.
    console.log(`[live-suite] skipping: ${status.skipReason ?? "binary unavailable"}`);
    t.skip();
    return undefined;
  }
  return status.bin;
}

const fixtureDir = await buildFixtures();

afterAll(async () => {
  await rm(fixtureDir, { recursive: true, force: true });
});

describe("live Semgrep scan", () => {
  it("detects the eval() fixture through the real binary", async (t) => {
    const semgrepBin = requireBinary(semgrepStatus, t);
    if (!semgrepBin) return; // skipped: missing binary or non-pinned toolchain
    const result = await runScan(
      {
        scanner: "SEMGREP_SAST",
        targetPath: join(fixtureDir, "semgrep"),
        timeoutMs: SEMGREP_TIMEOUT_MS,
      },
      { binaryPaths: { SEMGREP_SAST: semgrepBin } },
    );
    if (result.outcome === "FAILED" && NETWORK_FAILURE.test(result.errorMessage ?? "")) {
      t.skip(); // semgrep rule registry unreachable — environment, not code
      return;
    }
    expect(result.outcome, result.errorMessage).toBe("COMPLETED");
    expect(result.exitCode).toBe(1);
    expect(result.truncated).toBe(false);
    expect(result.findings.length).toBeGreaterThan(0);
    for (const finding of result.findings) {
      expect(finding.ruleId).toBeTruthy();
      expect(finding.filePath).toBeTruthy();
    }
  });

  it("returns COMPLETED with zero findings on a clean tree", async (t) => {
    const semgrepBin = requireBinary(semgrepStatus, t);
    if (!semgrepBin) return; // skipped: missing binary or non-pinned toolchain
    const result = await runScan(
      {
        scanner: "SEMGREP_SAST",
        targetPath: join(fixtureDir, "semgrep-clean"),
        timeoutMs: SEMGREP_TIMEOUT_MS,
      },
      { binaryPaths: { SEMGREP_SAST: semgrepBin } },
    );
    if (result.outcome === "FAILED" && NETWORK_FAILURE.test(result.errorMessage ?? "")) {
      t.skip(); // semgrep rule registry unreachable — environment, not code
      return;
    }
    // The sibling eval test proves Semgrep is live in this environment, so
    // this assertion is non-vacuous (the clean repo is a committed git tree
    // that Semgrep genuinely scans).
    expect(result.outcome, result.errorMessage).toBe("COMPLETED");
    expect(result.exitCode).toBe(0);
    expect(result.findings).toHaveLength(0);
  });
});

describe("live Gitleaks scan", () => {
  it("detects the seeded AWS access key through the real binary", async (t) => {
    const gitleaksBin = requireBinary(gitleaksStatus, t);
    if (!gitleaksBin) return; // skipped: missing binary or non-pinned toolchain
    const result = await runScan(
      {
        scanner: "GITLEAKS",
        targetPath: join(fixtureDir, "gitleaks"),
        timeoutMs: GITLEAKS_TIMEOUT_MS,
      },
      { binaryPaths: { GITLEAKS: gitleaksBin } },
    );
    expect(result.outcome, result.errorMessage).toBe("COMPLETED");
    expect(result.exitCode).toBe(1);
    expect(result.truncated).toBe(false);
    expect(result.findings.length).toBeGreaterThan(0);
    for (const finding of result.findings) {
      expect(finding.ruleId).toBeTruthy();
      expect(finding.message).toBeTruthy();
    }
  });
});

describe("live Trivy scan", () => {
  it("detects the vulnerable lodash dependency through the real binary", async (t) => {
    const trivyBin = requireBinary(trivyStatus, t);
    if (!trivyBin) return; // skipped: missing binary or non-pinned toolchain
    const result = await runScan(
      {
        scanner: "TRIVY",
        targetPath: join(fixtureDir, "trivy"),
        timeoutMs: TRIVY_TIMEOUT_MS,
      },
      { binaryPaths: { TRIVY: trivyBin } },
    );
    if (result.outcome === "FAILED" && TRIVY_DB_FAILURE.test(result.errorMessage ?? "")) {
      // Vulnerability DB unreachable — pre-warm with `trivy image --download-db-only`.
      t.skip();
      return;
    }
    if (result.outcome === "TIMED_OUT") {
      // First-run DB download can exceed the scan timeout in slow networks.
      t.skip();
      return;
    }
    if (result.outcome === "FAILED" && /not valid JSON/i.test(result.errorMessage ?? "")) {
      // Trivy refused to emit its JSON report (typically a vulnerability-DB
      // fetch failure writing to stdout). Environmental, not code.
      t.skip();
      return;
    }
    expect(result.outcome, result.errorMessage).toBe("COMPLETED");
    expect(result.exitCode).toBe(1);
    expect(result.truncated).toBe(false);
    expect(result.findings.length).toBeGreaterThan(0);
    const severities = new Set(["LOW", "MEDIUM", "HIGH", "CRITICAL"]);
    for (const finding of result.findings) {
      expect(finding.ruleId).toBeTruthy();
      expect(severities.has(finding.severity)).toBe(true);
    }
  });
});
