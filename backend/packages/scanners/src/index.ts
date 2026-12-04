/**
 * @premortem/scanners — scanner execution adapters for isolated scan workers.
 *
 * This package is imported ONLY by background workers. It contains the only
 * code in the platform that spawns scanner binaries; the API server never
 * executes a scanner process.
 */
export { runScan } from "./runScan";
export type { ScanDeps } from "./runScan";
export { buildScannerCommand, gitleaksReportPath } from "./adapters";
export { runCli } from "./runner";
export type { RunCliOptions, RunCliResult } from "./runner";
export * from "@premortem/connectors";
