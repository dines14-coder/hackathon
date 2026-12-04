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
import { EncryptedSecretStore, SecretStore } from "./security/secretStore";
import { AuditService } from "./services/auditService";
import { ExecutionService } from "./services/executionService";
import { IntegrationService } from "./services/integrationService";
import { MonitoringService } from "./services/monitoringService";
import { LogService } from "./services/logService";
import { IncidentService } from "./services/incidentService";
import { AlertService } from "./services/alertService";
import { DependencyService } from "./services/dependencyService";
import { SecurityScanService } from "./services/securityScanService";
import { SecurityFindingService } from "./services/securityFindingService";
import { SecurityPolicyService } from "./services/securityPolicyService";
import {
  createDefaultTransport,
  NotificationService,
  EmailDeliveryProvider,
  HttpEmailProvider,
  SecurityNotificationService,
} from "./services/notificationService";

/**
 * Worker-side bootstrap of the shared domain services (spec Task 5). The
 * worker reuses the exact same repositories, secret store, integration and
 * execution services as the API — there is no second code path for business
 * rules. Phase 3 adds the security services (scans, findings, policies,
 * outbox notifications); Phase 6 adds the observability services (monitoring,
 * logs, incidents, alerts, dependencies, alert notifications) so the worker
 * can evaluate alert rules, run dependency checks and deliver notifications
 * with the same validation the API applies. Exposed through the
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
  // Phase 3 — Security Command Center
  securityScans: SecurityScanService;
  securityFindings: SecurityFindingService;
  securityPolicies: SecurityPolicyService;
  /** Phase 3 security outbox notifications (email delivery). */
  notifications: SecurityNotificationService;
  secrets: SecretStore;
  // Phase 6 — observability, incidents, dependencies and alerts
  monitoring: MonitoringService;
  logs: LogService;
  incidents: IncidentService;
  alerts: AlertService;
  dependencies: DependencyService;
  /** Phase 6 alert notifications (webhook/platform/email transports). */
  alertNotifications: NotificationService;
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
  /** B7: optional email delivery provider (same env config as the API). */
  notificationProviderUrl?: string;
  notificationProviderToken?: string;
  notificationFromEmail?: string;
}): Promise<WorkerSupport> {
  await connectToMongo(opts.mongoUri);
  const db = createMongoDb();
  const audit = new AuditService(db);
  const secrets = new EncryptedSecretStore(db, opts.secretEncryptionKey);
  const integrations = new IntegrationService(
    db,
    connectorRegistry,
    secrets,
    audit,
    opts.httpFactory,
  );
  const enqueue: EnqueueJob =
    opts.enqueue ??
    (async () => {
      throw new Error("worker support has no queue producer wired");
    });

  // B7: when the provider is unconfigured, outbox entries stay honest and
  // delivery attempts terminate FAILED instead of pretending success.
  let emailProvider: EmailDeliveryProvider | undefined;
  if (opts.notificationProviderUrl) {
    const hostname = new URL(opts.notificationProviderUrl).hostname;
    const http: HttpClient =
      opts.httpFactory?.() ??
      createGuardedHttpClient({
        allowlist: [hostname],
        allowLocalhost: process.env.NODE_ENV !== "production",
      });
    emailProvider = new HttpEmailProvider(
      http,
      opts.notificationProviderUrl,
      opts.notificationProviderToken,
    );
  }
  const notifications = new SecurityNotificationService(
    db,
    audit,
    emailProvider,
    enqueue,
    opts.notificationFromEmail ?? "security@premortem.local",
  );
  const securityScans = new SecurityScanService(db, audit, enqueue, notifications);
  const securityPolicies = new SecurityPolicyService(db, audit);
  const securityFindings = new SecurityFindingService(db, audit, notifications);
  const executions = new ExecutionService(
    db,
    integrations,
    audit,
    securityScans,
    securityPolicies,
    enqueue,
    notifications,
  );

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
  const alertNotifications = new NotificationService(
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
  const alerts = new AlertService(db, audit, incidents, alertNotifications, enqueue);

  return {
    db,
    audit,
    integrations,
    executions,
    securityScans,
    securityFindings,
    securityPolicies,
    notifications,
    secrets,
    monitoring: new MonitoringService(db, observability.metricRetentionDays ?? 90),
    logs: new LogService(db, observability.logRetentionDays ?? 30),
    incidents,
    alerts,
    dependencies,
    alertNotifications,
    enqueue,
    close: async () => {
      await mongoose.connection.close().catch(() => undefined);
    },
  };
}

export type { EnqueueJob } from "./queue";
export type { Db } from "./repos";
export { ExecutionService, MAX_SYNC_POLLS } from "./services/executionService";
export { AlertService } from "./services/alertService";
export { DependencyService } from "./services/dependencyService";
export { NotificationService } from "./services/notificationService";
export { EncryptedSecretStore } from "./security/secretStore";
export type { SecretStore } from "./security/secretStore";
export { SecurityScanService, SYSTEM_SCAN_ACTOR } from "./services/securityScanService";
export { SecurityFindingService } from "./services/securityFindingService";
export { SecurityPolicyService } from "./services/securityPolicyService";
export {
  SecurityNotificationService,
  HttpEmailProvider,
  MAX_DELIVERY_ATTEMPTS,
} from "./services/notificationService";
export type { EmailDeliveryProvider } from "./services/notificationService";
