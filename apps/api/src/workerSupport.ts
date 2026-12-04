import mongoose from "mongoose";
import {
  connectorRegistry,
  createGuardedHttpClient,
  HttpClient,
} from "@premortem/connectors";
import { createMongoDb } from "./db/repos";
import { connectToMongo } from "./db/mongo";
import { EnqueueJob } from "./queue";
import { Db } from "./repos";
import { EncryptedSecretStore } from "./security/secretStore";
import { AuditService } from "./services/auditService";
import { ExecutionService } from "./services/executionService";
import { IntegrationService } from "./services/integrationService";
import { MonitoringService } from "./services/monitoringService";
import { LogService } from "./services/logService";
import { IncidentService } from "./services/incidentService";
import { AlertService } from "./services/alertService";
import { DependencyService } from "./services/dependencyService";
import {
  createDefaultTransport,
  NotificationService,
} from "./services/notificationService";

/**
 * Worker-side bootstrap of the shared domain services (spec Task 5). The
 * worker reuses the exact same repositories, secret store, integration and
 * execution services as the API — there is no second code path for business
 * rules. Phase 6 adds the observability services (monitoring, logs,
 * incidents, alerts, dependencies, notifications) so the worker can evaluate
 * alert rules, run dependency checks and deliver notifications with the same
 * validation the API applies. Exposed through the
 * `@premortem/api/worker-support` package export so the worker never imports
 * the Express app.
 */
export interface WorkerObservabilityOptions {
  logRetentionDays?: number;
  metricRetentionDays?: number;
  dependencyCheckRetentionDays?: number;
  /** SSRF allowlist for dependency URL checks. */
  dependencyCheckAllowedHosts?: string[];
  /** Plain-HTTP loopback targets (dev/test mock servers only). */
  dependencyCheckAllowLocalhost?: boolean;
  /** Per-check HTTP timeout for dependency URL checks. */
  dependencyCheckTimeoutMs?: number;
  /** Optional webhook URL for WEBHOOK notification deliveries. */
  notificationWebhookUrl?: string;
}

export interface WorkerSupport {
  db: Db;
  audit: AuditService;
  integrations: IntegrationService;
  executions: ExecutionService;
  monitoring: MonitoringService;
  logs: LogService;
  incidents: IncidentService;
  alerts: AlertService;
  dependencies: DependencyService;
  notifications: NotificationService;
  enqueue: EnqueueJob;
  close(): Promise<void>;
}

export async function buildWorkerSupport(opts: {
  mongoUri: string;
  /** Must match the API's SECRET_ENCRYPTION_KEY (credentials are shared). */
  secretEncryptionKey: string;
  /** Overridable connector HTTP transport (tests inject fakes). */
  httpFactory?: () => HttpClient;
  /** Queue producer, wired by the worker process itself. */
  enqueue?: EnqueueJob;
  /** Phase 6 observability configuration (defaults match the API). */
  observability?: WorkerObservabilityOptions;
}): Promise<WorkerSupport> {
  await connectToMongo(opts.mongoUri);
  const db = createMongoDb();
  const audit = new AuditService(db);
  const integrations = new IntegrationService(
    db,
    connectorRegistry,
    new EncryptedSecretStore(db, opts.secretEncryptionKey),
    audit,
    opts.httpFactory,
  );
  const enqueue: EnqueueJob =
    opts.enqueue ??
    (async () => {
      throw new Error("worker support has no queue producer wired");
    });
  const executions = new ExecutionService(db, integrations, audit, enqueue);

  const observability = opts.observability ?? {};
  const allowLocalhost =
    observability.dependencyCheckAllowLocalhost ?? process.env.NODE_ENV !== "production";
  const allowedHosts = observability.dependencyCheckAllowedHosts ?? [];
  const dependencyHttp = createGuardedHttpClient({
    allowlist: allowedHosts,
    allowLocalhost,
    timeoutMs: observability.dependencyCheckTimeoutMs ?? 10_000,
  });
  const incidents = new IncidentService(db, audit);
  const dependencies = new DependencyService(db, {
    http: dependencyHttp,
    allowedHosts,
    allowLocalhost,
    checkRetentionDays: observability.dependencyCheckRetentionDays ?? 90,
  });
  const notifications = new NotificationService(
    db,
    createDefaultTransport(
      observability.notificationWebhookUrl
        ? {
            webhookUrl: observability.notificationWebhookUrl,
            http: createGuardedHttpClient({
              allowlist: [new URL(observability.notificationWebhookUrl).hostname],
              allowLocalhost,
              timeoutMs: 10_000,
            }),
          }
        : {},
    ),
  );
  const alerts = new AlertService(db, audit, incidents, notifications, enqueue);

  return {
    db,
    audit,
    integrations,
    executions,
    monitoring: new MonitoringService(db, observability.metricRetentionDays ?? 90),
    logs: new LogService(db, observability.logRetentionDays ?? 30),
    incidents,
    alerts,
    dependencies,
    notifications,
    enqueue,
    close: async () => {
      await mongoose.connection.close().catch(() => undefined);
    },
  };
}

export type { EnqueueJob } from "./queue";
export { ExecutionService, MAX_SYNC_POLLS } from "./services/executionService";
export { AlertService } from "./services/alertService";
export { DependencyService } from "./services/dependencyService";
export { NotificationService } from "./services/notificationService";
