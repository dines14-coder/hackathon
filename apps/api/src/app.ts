import express, { Express, NextFunction, Request, Response } from "express";
import cookieParser from "cookie-parser";
import cors from "cors";
import helmet from "helmet";
import swaggerUi from "swagger-ui-express";
import { AppConfig } from "./config";
import { ApiError, errorHandler } from "./errors";
import { getLogger } from "./logger";
import { apiLimiter } from "./middleware/rateLimits";
import { createAuthenticate } from "./middleware/authenticate";
import { requirePermission } from "./middleware/authorize";
import { Db } from "./repos";
import { TokenService } from "./security/tokens";
import { EncryptedSecretStore } from "./security/secretStore";
import { connectorRegistry, createGuardedHttpClient, HttpClient } from "@premortem/connectors";
import { AuditService } from "./services/auditService";
import { AuthService } from "./services/authService";
import { UserService } from "./services/userService";
import { ProjectService } from "./services/projectService";
import { EnvironmentService } from "./services/environmentService";
import { ClassificationService } from "./services/classificationService";
import { PlatformService } from "./services/platformService";
import { IntegrationService } from "./services/integrationService";
import { PipelineService } from "./services/pipelineService";
import { ExecutionService } from "./services/executionService";
import { MonitoringService } from "./services/monitoringService";
import { LogService } from "./services/logService";
import { IncidentService } from "./services/incidentService";
import { AlertService } from "./services/alertService";
import { DependencyService } from "./services/dependencyService";
import { SecurityScanService } from "./services/securityScanService";
import { SecurityFindingService } from "./services/securityFindingService";
import { SecurityPolicyService } from "./services/securityPolicyService";
import { SecurityWorkspaceService } from "./services/securityWorkspaceService";
import {
  createDefaultTransport,
  NotificationService,
  EmailDeliveryProvider,
  HttpEmailProvider,
  SecurityNotificationService,
} from "./services/notificationService";
import { EnqueueJob } from "./queue";
import { createAuthRouter } from "./routes/auth";
import { createUsersRouter } from "./routes/users";
import { createProjectsRouter } from "./routes/projects";
import { createEnvironmentsRouter } from "./routes/environments";
import { createIntegrationsRouter } from "./routes/integrations";
import { createPipelinesRouter } from "./routes/pipelines";
import { createExecutionsRouter } from "./routes/executions";
import { createWebhooksRouter } from "./routes/webhooks";
import { createSecurityScansRouter } from "./routes/securityScans";
import { createSecurityFindingsRouter } from "./routes/securityFindings";
import { createSecurityPoliciesRouter } from "./routes/securityPolicies";
import { createSecurityNotificationsRouter } from "./routes/securityNotifications";
import { createSecurityProductsRouter } from "./routes/securityProducts";
import { createSecurityEngagementsRouter } from "./routes/securityEngagements";
import { createSecurityReportRouter } from "./routes/securityReport";
import { createAuditRouter } from "./routes/audit";
import { createSettingsRouter } from "./routes/settings";
import { createMeRouter } from "./routes/me";
import { createHealthRouter } from "./routes/health";
import { createMonitoringRouter } from "./routes/monitoring";
import { createLogsRouter } from "./routes/logs";
import { createIncidentsRouter } from "./routes/incidents";
import { createAlertsRouter } from "./routes/alerts";
import { createDependenciesRouter } from "./routes/dependencies";
import openapiDoc from "./swagger/openapi.json";

export interface AppServices {
  auth: AuthService;
  users: UserService;
  projects: ProjectService;
  environments: EnvironmentService;
  classifications: ClassificationService;
  platform: PlatformService;
  audit: AuditService;
  integrations: IntegrationService;
  pipelines: PipelineService;
  executions: ExecutionService;
  // Phase 6 — observability, incidents, dependencies and alerts
  monitoring: MonitoringService;
  logs: LogService;
  incidents: IncidentService;
  alerts: AlertService;
  dependencies: DependencyService;
  // Phase 3 — Security Command Center
  securityScans: SecurityScanService;
  securityFindings: SecurityFindingService;
  securityPolicies: SecurityPolicyService;
  securityWorkspace: SecurityWorkspaceService;
  /** Phase 6 alert notifications (webhook/platform/email transports). */
  notifications: NotificationService;
  /** Phase 3 security outbox notifications (email delivery). */
  securityNotifications: SecurityNotificationService;
}

export interface AppDeps {
  db: Db;
  config: AppConfig;
  /** Overridable health probes (tests inject fakes). */
  health?: {
    mongo: () => boolean;
    redis: () => Promise<boolean>;
  };
  /** Overridable connector HTTP transport (tests inject fakes). */
  httpFactory?: () => HttpClient;
  /** Optional queue producer for async work (worker wiring; tests inject fakes). */
  enqueue?: EnqueueJob;
}

export function createApp(deps: AppDeps): { app: Express; services: AppServices } {
  const { db, config } = deps;
  const tokens = new TokenService(config);
  const audit = new AuditService(db);
  const integrations = new IntegrationService(
    db,
    connectorRegistry,
    new EncryptedSecretStore(db, config.SECRET_ENCRYPTION_KEY),
    audit,
    deps.httpFactory,
  );
  const incidentsService = new IncidentService(db, audit);

  // Phase 6 — alert notifications via the configured webhook transport.
  const notificationsService = new NotificationService(
    db,
    createDefaultTransport(
      config.NOTIFICATION_WEBHOOK_URL
        ? {
            webhookUrl: config.NOTIFICATION_WEBHOOK_URL,
            http: createGuardedHttpClient({
              allowlist: [new URL(config.NOTIFICATION_WEBHOOK_URL).hostname],
              allowLocalhost: !config.isProduction,
              timeoutMs: 10_000,
            }),
          }
        : {},
    ),
  );

  // B7 (Phase 3): the security notification outbox service with the
  // configurable email provider. When NOTIFICATION_PROVIDER_URL is unset, the
  // provider is absent and delivery attempts terminate FAILED — never faked
  // as delivered.
  let emailProvider: EmailDeliveryProvider | undefined;
  if (config.NOTIFICATION_PROVIDER_URL) {
    const hostname = new URL(config.NOTIFICATION_PROVIDER_URL).hostname;
    const http: HttpClient =
      deps.httpFactory?.() ??
      createGuardedHttpClient({
        allowlist: [hostname],
        allowLocalhost: !config.isProduction,
      });
    emailProvider = new HttpEmailProvider(
      http,
      config.NOTIFICATION_PROVIDER_URL,
      config.NOTIFICATION_PROVIDER_TOKEN,
    );
  }
  const securityNotifications = new SecurityNotificationService(
    db,
    audit,
    emailProvider,
    deps.enqueue,
    config.NOTIFICATION_FROM_EMAIL,
  );

  const securityScans = new SecurityScanService(db, audit, deps.enqueue, securityNotifications);
  const securityPolicies = new SecurityPolicyService(db, audit);
  const securityWorkspace = new SecurityWorkspaceService(db, audit);
  const services: AppServices = {
    audit,
    auth: new AuthService(db, tokens, config, audit),
    users: new UserService(db, audit),
    projects: new ProjectService(db, audit),
    environments: new EnvironmentService(db, audit),
    classifications: new ClassificationService(db, audit),
    platform: new PlatformService(db),
    integrations,
    pipelines: new PipelineService(db, audit),
    securityScans,
    executions: new ExecutionService(
      db,
      integrations,
      audit,
      securityScans,
      securityPolicies,
      deps.enqueue,
      securityNotifications,
    ),
    securityFindings: new SecurityFindingService(db, audit, securityNotifications),
    securityPolicies,
    securityWorkspace,
    monitoring: new MonitoringService(db, config.METRIC_RETENTION_DAYS),
    logs: new LogService(db, config.LOG_RETENTION_DAYS),
    incidents: incidentsService,
    alerts: new AlertService(
      db,
      audit,
      incidentsService,
      notificationsService,
      deps.enqueue,
    ),
    dependencies: new DependencyService(db, {
      http: createGuardedHttpClient({
        allowlist: config.DEPENDENCY_CHECK_ALLOWED_HOSTS.split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        allowLocalhost: !config.isProduction,
        timeoutMs: config.DEPENDENCY_CHECK_TIMEOUT_MS,
      }),
      allowedHosts: config.DEPENDENCY_CHECK_ALLOWED_HOSTS.split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      allowLocalhost: !config.isProduction,
      checkRetentionDays: config.DEPENDENCY_CHECK_RETENTION_DAYS,
    }),
    notifications: notificationsService,
    securityNotifications,
  };

  const app = express();
  app.set("trust proxy", 1);
  app.use(helmet());
  app.use(
    cors({
      origin: config.corsOrigins,
      credentials: true,
    }),
  );

  // Provider webhooks are signature-authenticated and need the RAW body, so
  // they are mounted before the JSON body parser and the auth chain.
  app.use(
    "/api/v1/webhooks",
    createWebhooksRouter({
      db,
      integrations: services.integrations,
      enqueue: deps.enqueue,
    }),
  );

  app.use(express.json({ limit: "1mb" }));
  app.use(cookieParser());

  // Minimal request log (method, path, status, duration).
  app.use((req: Request, res: Response, next: NextFunction) => {
    const start = Date.now();
    res.on("finish", () => {
      getLogger().info(
        {
          method: req.method,
          path: req.path,
          status: res.statusCode,
          ms: Date.now() - start,
        },
        "request",
      );
    });
    next();
  });

  // Health (no auth)
  app.use("/health", createHealthRouter(deps.health));

  // API docs (no auth)
  app.use(
    "/api-docs",
    swaggerUi.serve,
    swaggerUi.setup(openapiDoc as swaggerUi.JsonObject),
  );
  app.get("/api-docs/openapi.json", (_req, res) => res.json(openapiDoc));

  // Auth routes (cookie + limiter protected)
  app.use("/api/v1/auth", createAuthRouter({ db, config, tokens, auth: services.auth, audit }));

  // Authenticated API
  const authenticate = createAuthenticate(db, tokens);
  app.use("/api/v1", authenticate, apiLimiter);

  app.use(
    "/api/v1/users",
    createUsersRouter({ users: services.users, auth: services.auth, audit }),
  );
  app.use("/api/v1/projects", createProjectsRouter({ projects: services.projects, audit }));
  app.use(
    "/api/v1/environments",
    createEnvironmentsRouter({ environments: services.environments, audit }),
  );
  app.use(
    "/api/v1/integrations",
    createIntegrationsRouter({ integrations: services.integrations, audit, db }),
  );
  app.use(
    "/api/v1/pipelines",
    createPipelinesRouter({ pipelines: services.pipelines, audit }),
  );
  app.use(
    "/api/v1",
    createExecutionsRouter({ executions: services.executions, audit }),
  );
  // Phase 3 — Security Command Center
  app.use(
    "/api/v1",
    createSecurityScansRouter({ securityScans: services.securityScans, audit }),
  );
  app.use(
    "/api/v1",
    createSecurityFindingsRouter({ securityFindings: services.securityFindings, audit }),
  );
  app.use(
    "/api/v1",
    createSecurityPoliciesRouter({ securityPolicies: services.securityPolicies, audit }),
  );
  app.use(
    "/api/v1",
    createSecurityNotificationsRouter({ notifications: services.securityNotifications, audit }),
  );
  app.use(
    "/api/v1",
    createSecurityProductsRouter({ workspace: services.securityWorkspace, audit }),
  );
  app.use(
    "/api/v1",
    createSecurityEngagementsRouter({ workspace: services.securityWorkspace, audit }),
  );
  app.use(
    "/api/v1",
    createSecurityReportRouter({ workspace: services.securityWorkspace, audit }),
  );
  // Phase 6 — observability, incidents, dependencies and alerts
  app.use(
    "/api/v1/monitoring",
    createMonitoringRouter({ monitoring: services.monitoring, audit }),
  );
  app.use("/api/v1/logs", createLogsRouter({ logs: services.logs, audit }));
  app.use(
    "/api/v1/incidents",
    createIncidentsRouter({ incidents: services.incidents, audit }),
  );
  app.use("/api/v1/alerts", createAlertsRouter({ alerts: services.alerts, audit }));
  app.use(
    "/api/v1/dependencies",
    createDependenciesRouter({ dependencies: services.dependencies, audit }),
  );
  app.use("/api/v1/audit", createAuditRouter({ audit }));
  app.use(
    "/api/v1/settings",
    createSettingsRouter({ classifications: services.classifications, audit }),
  );
  app.use(
    "/api/v1",
    createMeRouter({ db, tokens, audit }),
  );

  // Dashboard statistics — real persisted data only.
  app.get(
    "/api/v1/platform/dashboard",
    requirePermission(audit, "project:read"),
    async (req, res, next) => {
      try {
        const stats = await services.platform.stats(req.auth!.tenantId);
        res.json(stats);
      } catch (err) {
        next(err);
      }
    },
  );

  // 404 for unknown routes
  app.use((_req, _res, next) => {
    next(ApiError.notFound("Route not found"));
  });

  app.use(errorHandler);
  return { app, services };
}
