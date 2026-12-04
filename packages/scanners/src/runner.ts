import { spawn, type ChildProcess } from "node:child_process";
import { promises as fs } from "node:fs";
import { ConnectorError } from "@premortem/connectors";

/**
 * Hardened CLI runner for scanner binaries.
 *
 * Safety contract (spec B9):
 * - `shell: false` always — argv is passed straight to execve, never through
 *   an interpreter.
 * - Output is byte-capped so a runaway scanner cannot exhaust worker memory.
 * - Wall-clock timeout kills the process (SIGTERM, then SIGKILL after a grace
 *   period) so scans cannot hang a worker indefinitely.
 * - The caller (scan adapters) owns argv construction from fixed flags; no
 *   user-supplied parameter ever reaches this runner.
 */

export interface RunCliOptions {
  binaryPath: string;
  /** Fixed argv for the scanner binary (no shell interpolation). */
  args: string[];
  cwd?: string;
  timeoutMs?: number;
  /** Cap for the scanner's primary output (stdout or report file). */
  maxOutputBytes?: number;
  /**
   * When set, the process stdout is ignored and this file's content is read
   * as the scanner's report instead (used by scanners that emit reports to
   * disk, e.g. Gitleaks).
   */
  outputFile?: string;
}

export interface RunCliResult {
  /** Raw exit code; null when the process was killed (timeout) or failed to start. */
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  /** True when the primary output exceeded the byte cap. */
  truncated: boolean;
}

const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;
const DEFAULT_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const KILL_GRACE_MS = 5_000;
/** stderr is diagnostic only — cap it harder than the primary output. */
const MAX_STDERR_BYTES = 64 * 1024;

function cappedCollector(maxBytes: number) {
  let length = 0;
  let truncated = false;
  const parts: Buffer[] = [];
  return {
    get truncated() {
      return truncated;
    },
    push(chunk: Buffer): void {
      parts.push(chunk);
      length += chunk.length;
      if (length > maxBytes) truncated = true;
    },
    text(): string {
      return Buffer.concat(parts).toString("utf8").slice(0, maxBytes);
    },
  };
}

function killEscalated(child: ChildProcess, signal: NodeJS.Signals): void {
  child.kill(signal);
  const escalate = setTimeout(() => child.kill("SIGKILL"), KILL_GRACE_MS);
  child.once("exit", () => clearTimeout(escalate));
}

async function readCappedFile(
  filePath: string,
  maxBytes: number,
): Promise<{ text: string; truncated: boolean }> {
  let handle;
  try {
    handle = await fs.open(filePath, "r");
  } catch (cause) {
    throw new ConnectorError(
      "SCAN_OUTPUT_INVALID",
      `scanner report file was not produced: ${filePath}`,
      undefined,
      false,
      { cause: cause instanceof Error ? cause.message : String(cause) },
    );
  }
  try {
    const stat = await handle.stat();
    const bytesToRead = Math.min(stat.size, maxBytes);
    const buffer = Buffer.alloc(bytesToRead);
    await handle.read(buffer, 0, bytesToRead, 0);
    return {
      text: buffer.toString("utf8"),
      truncated: stat.size > maxBytes,
    };
  } finally {
    await handle.close();
  }
}

export async function runCli(opts: RunCliOptions): Promise<RunCliResult> {
  const maxOutputBytes = opts.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const stdout = cappedCollector(maxOutputBytes);
  const stderr = cappedCollector(MAX_STDERR_BYTES);

  const child = spawn(opts.binaryPath, opts.args, {
    cwd: opts.cwd,
    shell: false,
    windowsHide: true,
    stdio: opts.outputFile
      ? ["ignore", "ignore", "pipe"]
      : ["ignore", "pipe", "pipe"],
  });

  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    killEscalated(child, "SIGTERM");
  }, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);

  const exitPromise = new Promise<{ exitCode: number | null }>(
    (resolve, reject) => {
      child.once("error", (err) => {
        clearTimeout(timer);
        reject(
          new ConnectorError(
            "CONFIG_INVALID",
            `scanner binary could not be started: ${opts.binaryPath}`,
            undefined,
            false,
            { cause: err.message },
          ),
        );
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        resolve({ exitCode: code ?? null });
      });
    },
  );

  if (!opts.outputFile) {
    child.stdout?.on("data", (chunk: Buffer) => stdout.push(chunk));
  } else {
    child.stdout?.on("data", () => undefined); // drain; report goes to file
  }
  child.stderr?.on("data", (chunk: Buffer) => stderr.push(chunk));

  const { exitCode } = await exitPromise;

  let report: { text: string; truncated: boolean };
  if (opts.outputFile) {
    report = await readCappedFile(opts.outputFile, maxOutputBytes);
  } else {
    report = { text: stdout.text(), truncated: stdout.truncated };
  }

  return {
    exitCode,
    stdout: report.text,
    stderr: stderr.text(),
    timedOut,
    truncated: report.truncated,
  };
}
