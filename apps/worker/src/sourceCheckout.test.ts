import { afterEach, describe, expect, it, vi } from "vitest";
import { PassThrough } from "node:stream";
import { promises as fs, readFileSync, statSync } from "node:fs";

vi.mock("node:child_process", () => ({
  spawn: vi.fn(),
}));

import { spawn } from "node:child_process";
import { checkoutSource } from "./sourceCheckout";

/**
 * Gap 1 regression tests: the SCM credential must never reach git's process
 * argv (world-readable via /proc/<pid>/cmdline). The checkout passes the
 * token through a mode-0600 config file referenced by `-c include.path`,
 * applies it to every git invocation, and removes the file afterwards.
 * `spawn` is stubbed so the exact argv of every git call is observable.
 */

const HEAD_SHA = "abcdef1234567890abcdef1234567890abcdef12";

type SpawnOpts = { env?: Record<string, string | undefined> };

function stubSpawn() {
  const argvs: string[][] = [];
  const envs: SpawnOpts[] = [];
  /** Config file snapshots taken while checkout runs (dir is removed after). */
  const cfgSnapshots: { path: string; content: string; mode: number }[] = [];
  const mocked = spawn as unknown as ReturnType<typeof vi.fn>;
  mocked.mockImplementation((_cmd: string, args: string[], opts: SpawnOpts) => {
    argvs.push([...args]);
    envs.push(opts);
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const child = {
      stdout,
      stderr,
      kill: vi.fn(),
      once: vi.fn((event: string, cb: (arg: unknown) => void) => {
        if (event !== "exit") return;
        // Deliver stdout, then resolve on the next macrotask so the stream
        // 'data' listeners attached by runGit observe the bytes first.
        setImmediate(() => {
          if (args[0] === "rev-parse") {
            stdout.push(`${HEAD_SHA}\n`);
          }
          // Snapshot the credential config synchronously before the
          // checkout's finally-block can delete it.
          const includeIdx = args.indexOf("-c");
          if (includeIdx >= 0 && cfgSnapshots.length === 0) {
            const cfgPath = args[includeIdx + 1].replace("include.path=", "");
            try {
              cfgSnapshots.push({
                path: cfgPath,
                content: readFileSync(cfgPath, "utf8"),
                mode: statSync(cfgPath).mode,
              });
            } catch {
              // Never let snapshotting break the simulated git call.
            }
          }
          stdout.push(null);
          stderr.push(null);
          cb(0);
        });
      }),
      on: vi.fn(),
    };
    return child;
  });
  return { argvs, envs, cfgSnapshots };
}

afterEach(() => {
  (spawn as unknown as ReturnType<typeof vi.fn>).mockReset();
});

describe("checkoutSource credential handling (gap 1)", () => {
  it("never places the token in git argv — it rides in a 0600 include.path config", async () => {
    const { argvs, envs, cfgSnapshots } = stubSpawn();
    const token = "ghp_supersecrettoken123";

    const result = await checkoutSource(
      { repository: "hemas/payments", branch: "main" },
      token,
    );

    expect(result.headSha).toBe(HEAD_SHA);
    // Every git invocation (clone, rev-parse) must be credential-free argv.
    expect(argvs.length).toBeGreaterThanOrEqual(2);
    const allArgs = argvs.flat().join("\u0000");
    expect(allArgs).not.toContain(token);
    expect(allArgs).not.toContain("Authorization");
    // The config reference appears on every network git invocation (clone
    // and fetch/checkout); the local rev-parse needs no credential.
    for (const argv of argvs) {
      if (argv[0] === "rev-parse") continue;
      const includeIdx = argv.indexOf("-c");
      expect(includeIdx).toBeGreaterThanOrEqual(0);
      expect(argv[includeIdx + 1]).toMatch(/^include\.path=/);
    }
    // Credentials are never prompted interactively.
    for (const opts of envs) {
      expect(opts.env?.GIT_TERMINAL_PROMPT).toBe("0");
    }

    // The config file holds the token with 0600 perms (snapshot taken while
    // checkout was running)…
    expect(cfgSnapshots.length).toBe(1);
    expect(cfgSnapshots[0].content).toBe(
      `[http "https://github.com/"]\n\textraHeader = Authorization: Bearer ${token}\n`,
    );
    expect(cfgSnapshots[0].mode & 0o777).toBe(0o600);
    // …and the config dir is removed after checkout.
    await expect(fs.access(cfgSnapshots[0].path)).rejects.toThrow();
  });

  it("sanitizes newlines/tabs out of the token before writing the config", async () => {
    const { cfgSnapshots } = stubSpawn();
    const malicious = "abc\r\n\t[core]\n\tfoo=bar";

    await checkoutSource({ repository: "hemas/payments" }, malicious);

    expect(cfgSnapshots.length).toBe(1);
    // The injected control characters are stripped, so no extra config key
    // can be smuggled in — the whole token stays on one value line.
    expect(cfgSnapshots[0].content).toBe(
      `[http "https://github.com/"]\n\textraHeader = Authorization: Bearer abc[core]foo=bar\n`,
    );
    expect(cfgSnapshots[0].content).not.toContain("\t[core]");
  });

  it("clones without any credential plumbing when no token is supplied", async () => {
    const { argvs } = stubSpawn();

    const result = await checkoutSource({ repository: "hemas/payments" }, null);

    expect(result.headSha).toBe(HEAD_SHA);
    const allArgs = argvs.flat();
    expect(allArgs).not.toContain("-c");
    expect(allArgs.join(" ")).not.toContain("include.path");
  });
});
