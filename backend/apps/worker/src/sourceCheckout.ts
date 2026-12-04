import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConnectorError } from "@premortem/connectors";
import type { Db } from "@premortem/api/worker-support";
import type { SecretStore } from "@premortem/api/worker-support";

/**
 * Source checkout for scan workers (B2).
 *
 * Scans run against a server-controlled checkout directory the worker owns.
 * The repository is always cloned from github.com — the API validates the
 * owner/name shape, so a user-supplied value can never point the clone at
 * an arbitrary host (SSRF guard). All git invocations use fixed argv with
 * shell:false. Credentials are written to a 0600 git config file and
 * referenced with `-c include.path=<file>` — the token never appears in
 * process argv (/proc/<pid>/cmdline) or in logs, and the header is scoped to
 * github.com so even a redirected clone cannot leak the credential.
 */

export interface CheckoutParams {
  repository: string;
  branch?: string;
  commitSha?: string;
}

export interface CheckoutResult {
  /** Absolute path of the fresh checkout directory. */
  dir: string;
  /**
   * The exact commit sha the checkout resolved to (branch tip or the pinned
   * commit). Persisted on the scan record so findings link to the precise
   * revision that was scanned.
   */
  headSha: string;
}

export type CheckoutFn = (
  params: CheckoutParams,
  token: string | null,
) => Promise<CheckoutResult>;

const CHECKOUT_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_GIT_OUTPUT_BYTES = 256 * 1024;

function runGit(
  args: string[],
  cwd?: string,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, {
      cwd,
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      // Never block waiting for interactive credentials — the checkout must
      // fail fast instead of hanging the scan worker.
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, CHECKOUT_TIMEOUT_MS);
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout = (stdout + chunk.toString("utf8")).slice(0, MAX_GIT_OUTPUT_BYTES);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(0, MAX_GIT_OUTPUT_BYTES);
    });
    child.once("error", (err) => {
      clearTimeout(timer);
      reject(
        new ConnectorError(
          "CONFIG_INVALID",
          "git binary could not be started — is git installed on the scan worker?",
          undefined,
          false,
          { cause: err.message },
        ),
      );
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(
          new ConnectorError(
            "TIMEOUT",
            `source checkout exceeded the ${CHECKOUT_TIMEOUT_MS}ms timeout`,
            undefined,
            true,
          ),
        );
        return;
      }
      if (code !== 0) {
        reject(
          new ConnectorError(
            "UPSTREAM_ERROR",
            `source checkout failed: ${stderr.trim() || `git exit ${code}`}`,
            undefined,
            true,
          ),
        );
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

/**
 * Production checkout: clones the pinned source into a fresh temp directory.
 * Live credentials are only used when the tenant has a CONNECTED github-scm
 * integration; otherwise the clone runs unauthenticated (public repos only).
 *
 * The credential is written to a mode-0600 git config file in a private temp
 * dir and applied to every git invocation via `-c include.path=<file>`. This
 * keeps the token out of the process argv entirely — the previous
 * `-c http.extraHeader=Authorization: Bearer <token>` form embedded the
 * token in /proc/<pid>/cmdline, which is world-readable on Linux.
 */
export async function checkoutSource(
  params: CheckoutParams,
  token: string | null,
): Promise<CheckoutResult> {
  const dir = await fs.mkdtemp(join(tmpdir(), "premortem-scan-"));
  let cfgDir: string | null = null;
  try {
    const gitArgs: string[] = [];
    if (token) {
      // Sanitize before writing into the config file: newlines/tabs could
      // otherwise inject additional config keys.
      const safeToken = token.replace(/[\r\n\t]/g, "").slice(0, 500);
      cfgDir = await fs.mkdtemp(join(tmpdir(), "premortem-gitcfg-"));
      const cfgPath = join(cfgDir, "auth.cfg");
      await fs.writeFile(
        cfgPath,
        `[http "https://github.com/"]\n\textraHeader = Authorization: Bearer ${safeToken}\n`,
        { mode: 0o600 },
      );
      gitArgs.push("-c", `include.path=${cfgPath}`);
    }

    const url = `https://github.com/${params.repository}.git`;
    const cloneArgs: string[] = [...gitArgs, "clone", "--quiet", "--no-tags", "--depth", "1"];
    if (params.branch) {
      cloneArgs.push("--branch", params.branch, "--single-branch");
    }
    cloneArgs.push(url, dir);
    await runGit(cloneArgs);
    if (params.commitSha) {
      await runGit([...gitArgs, "fetch", "--quiet", "--depth", "1", "origin", params.commitSha], dir);
      await runGit([...gitArgs, "checkout", "--quiet", "--detach", params.commitSha], dir);
    }
    const { stdout } = await runGit(["rev-parse", "HEAD"], dir);
    const headSha = stdout.trim();
    if (!/^[0-9a-f]{7,128}$/i.test(headSha)) {
      throw new ConnectorError(
        "UPSTREAM_ERROR",
        "could not resolve the checked-out HEAD commit sha",
        undefined,
        true,
      );
    }
    return { dir, headSha };
  } catch (err) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    throw err;
  } finally {
    if (cfgDir) {
      await fs.rm(cfgDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

/** Removes a checkout directory after the scan (best-effort). */
export async function cleanupCheckout(dir: string): Promise<void> {
  await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
}

/**
 * Resolves the SCM token for the tenant's CONNECTED github-scm integration,
 * or null when none exists. Values come from the encrypted secret store.
 */
export async function resolveScmToken(
  db: Db,
  secrets: SecretStore,
  tenantId: string,
): Promise<string | null> {
  const { items } = await db.integrations.list(tenantId, { skip: 0, limit: 50 }, { category: "SCM" });
  const integration = items.find(
    (i) => i.connectorId === "github-scm" && i.enabled && i.status === "CONNECTED",
  );
  if (!integration) return null;
  return secrets.get(tenantId, `integration:${integration.id}`, "token");
}
