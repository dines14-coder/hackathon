import { ConnectorCapability, ConnectorCategory } from "@premortem/shared";

/**
 * Connector SDK — the extension contract for the Universal Integration Hub.
 *
 * Every provider is described by a `ConnectorDefinition` and instantiated into
 * a `ConnectorInstance` bound to one tenant integration. Provider-specific
 * operations are modeled through capability interfaces (`scm`, `ci`, …), so
 * callers never assume all providers support identical actions.
 */

export interface ConfigField {
  key: string;
  label: string;
  type: "text" | "url" | "number" | "select";
  required?: boolean;
  placeholder?: string;
  options?: string[];
  help?: string;
  default?: string;
}

export interface CredentialField {
  key: string;
  label: string;
  required?: boolean;
  help?: string;
}

export interface HttpRequestOptions {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
}

export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

/**
 * HTTP transport injected into connectors. The production implementation is
 * SSRF-guarded (HTTPS + host allowlist); tests inject fakes.
 */
export interface HttpClient {
  request(url: string, opts?: HttpRequestOptions): Promise<HttpResponse>;
}

/** Resolves credential values from the encrypted secret store. Never returns raw values to API consumers. */
export interface SecretProvider {
  get(key: string): Promise<string | null>;
}

export interface ConnectorAuditEvent {
  action: string;
  outcome: "SUCCESS" | "FAILURE" | "INFO";
  metadata?: Record<string, string | number | boolean | undefined>;
}

/** Everything a connector instance may touch at runtime — no direct DB access. */
export interface ConnectorRuntime {
  tenantId: string;
  integrationId: string;
  /** Non-secret configuration values (from the integration record). */
  config: Record<string, string>;
  /** Credential values resolved on demand from the encrypted secret store. */
  secrets: SecretProvider;
  http: HttpClient;
  audit(event: ConnectorAuditEvent): Promise<void>;
}

export interface ConnectionTestResult {
  ok: boolean;
  message: string;
  metadata?: Record<string, string | number | boolean | undefined>;
}

export interface ConnectorHealth {
  status: "UNKNOWN" | "CONNECTED" | "ERROR";
  message?: string;
  checkedAt: Date;
}

// --- Capability data shapes (SCM) ---

export interface ScmRepository {
  id: string;
  name: string;
  fullName: string;
  defaultBranch?: string;
  private: boolean;
  url: string;
  description?: string;
}

export interface ScmBranch {
  name: string;
}

export interface ScmCommit {
  sha: string;
  message: string;
  author: string;
  committedAt: string;
}

export interface ScmPullRequest {
  number: number;
  title: string;
  state: string;
  headRef: string;
  baseRef: string;
  author: string;
  url: string;
}

export interface ScmChangedFile {
  filename: string;
  status: string;
  additions?: number;
  deletions?: number;
}

export interface ScmCapability {
  listRepositories(opts?: {
    query?: string;
    page?: number;
    pageSize?: number;
  }): Promise<{ items: ScmRepository[]; total: number }>;
  listBranches(repo: string): Promise<ScmBranch[]>;
  listCommits(repo: string, opts?: { branch?: string; limit?: number }): Promise<ScmCommit[]>;
  getPullRequest(repo: string, number: number): Promise<ScmPullRequest>;
  listChangedFiles(repo: string, number: number): Promise<ScmChangedFile[]>;
}

// --- Capability data shapes (CI) ---

export interface CiWorkflow {
  id: number;
  name: string;
  path: string;
  state: string;
  url: string;
}

export interface CiRun {
  id: number;
  workflowId?: number;
  name?: string;
  status: string;
  conclusion?: string | null;
  branch?: string;
  commitSha?: string;
  createdAt: string;
  updatedAt?: string;
  url: string;
}

export interface CiJobStep {
  name: string;
  status: string;
  conclusion?: string | null;
}

export interface CiJob {
  id: number;
  name: string;
  status: string;
  conclusion?: string | null;
  steps: CiJobStep[];
}

export interface CiCapability {
  listWorkflows(repo: string): Promise<CiWorkflow[]>;
  /** Manual triggering where supported (e.g. GitHub workflow_dispatch). */
  triggerWorkflow(
    repo: string,
    workflowId: string | number,
    ref: string,
    inputs?: Record<string, string>,
  ): Promise<{ runId?: number; accepted: boolean }>;
  getRun(repo: string, runId: number): Promise<CiRun>;
  listRuns(
    repo: string,
    opts?: { branch?: string; status?: string; limit?: number },
  ): Promise<CiRun[]>;
  cancelRun(repo: string, runId: number): Promise<void>;
  getJobs(repo: string, runId: number): Promise<CiJob[]>;
}

export interface WebhookEvent {
  eventType: string;
  deliveryId?: string;
  payload: unknown;
}

/** A live connector instance bound to a single tenant integration. */
export interface ConnectorInstance {
  testConnection(): Promise<ConnectionTestResult>;
  getHealth(): Promise<ConnectorHealth>;
  /** Present when the connector supports SCM operations. */
  scm?: ScmCapability;
  /** Present when the connector supports CI operations. */
  ci?: CiCapability;
  /** Webhook signature verification (must reject unverified payloads). */
  verifyWebhook?(rawBody: Buffer, signatureHeader: string | undefined): boolean | Promise<boolean>;
  parseWebhookEvent?(headers: Record<string, string>, rawBody: Buffer): WebhookEvent | null;
}

export interface ConnectorDefinition {
  /** Stable identifier, e.g. "github-scm". */
  id: string;
  name: string;
  category: ConnectorCategory;
  version: string;
  description: string;
  capabilities: ConnectorCapability[];
  configFields: ConfigField[];
  credentialFields: CredentialField[];
  create(runtime: ConnectorRuntime): ConnectorInstance;
}
