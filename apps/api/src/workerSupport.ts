import mongoose from "mongoose";
import { connectorRegistry, createGuardedHttpClient, HttpClient } from "@premortem/connectors";
import { createMongoDb } from "./db/repos";
import { connectToMongo } from "./db/mongo";
import { EnqueueJob } from "./queue";
import { Db } from "./repos";
import { EncryptedSecretStore, SecretStore } from "./security/secretStore";
import { AuditService } from "./services/auditService";
import { ExecutionService } from "./services/executionService";
import { IntegrationService } from "./services/integrationService";
import { SecurityScanService } from "./services/securityScanService";
import { SecurityFindingService } from "./services/securityFindingService";
import { SecurityPolicyService } from "./services/securityPolicyService";
import {
  EmailDeliveryProvider,
  HttpEmailProvider,
  SecurityNotificationService,
} from "./services/notificationService";

/**
 * Worker-side bootstrap of the shared domain services (spec Task 5). The
 * worker reuses the exact same repositories, secret store, integration and
 * execution services as the API — there is no second code path for business
 * rules. Exposed through the `@premortem/api/worker-support` package export
 * so the worker never imports the Express app.
 */
export interface WorkerSupport {
  db: Db;
  audit: AuditService;
  integrations: IntegrationService;
  executions: ExecutionService;
  securityScans: SecurityScanService;
  securityFindings: SecurityFindingService;
  securityPolicies: SecurityPolicyService;
  notifications: SecurityNotificationService;
  secrets: SecretStore;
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
  const executions = new ExecutionService(
    db,
    integrations,
    audit,
    securityScans,
    securityPolicies,
    enqueue,
    notifications,
  );
  const securityFindings = new SecurityFindingService(db, audit, notifications);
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
    enqueue,
    close: async () => {
      await mongoose.connection.close().catch(() => undefined);
    },
  };
}

export type { EnqueueJob } from "./queue";
export { ExecutionService, MAX_SYNC_POLLS } from "./services/executionService";
export type { Db } from "./repos";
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
