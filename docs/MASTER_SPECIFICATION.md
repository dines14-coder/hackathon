# PRE-MORTEM AI — MASTER DEVELOPMENT PROMPT V3.0

## PROJECT NAME

**Pre-Mortem AI — Intelligent DevSecOps, Predictive Risk & Production Reliability Platform**

## ROLE

Act as a principal software architect, enterprise full-stack developer, DevSecOps architect, AI security engineer, SRE, QA automation engineer, database architect and UI/UX designer.

Your responsibility is to architect, implement, test and document a complete enterprise-grade web application.

Follow the requirements below as the permanent product specification.

Build the application incrementally in eight phases. Preserve all previous working functionality when implementing later phases.

Do not claim functionality is complete unless its implementation exists and relevant tests have been executed successfully.

---

## IMPLEMENTATION STATUS (maintained per phase)

- **Phase 1 — Foundation and Security**: ✅ COMPLETE (accepted 2026-12-04). Report: `PHASE_1_REPORT.md`.
- **Phase 1.1 — Security Hardening**: ✅ COMPLETE (accepted 2026-12-04). Report: `PHASE_1_1_SECURITY_REVIEW.md`.
- **Phase 2 — Connectors and Pipelines**: ✅ COMPLETE (accepted 2026-12-04). Reports: `PHASE_2_IMPLEMENTATION_REPORT.md`, `CONNECTOR_SDK.md`, `PIPELINE_ARCHITECTURE.md`, `INTEGRATION_SECURITY.md`.
- **Phases 3–8**: backlogged — see `IMPLEMENTATION_PLAN.md`.

---

# PART A — PRODUCT REQUIREMENTS

## 1. BUSINESS OBJECTIVE

Build an intelligent application that helps development, QA, security, DevOps and operations teams identify potential failures before deployment, execute controlled releases, detect operational problems and investigate incidents efficiently.

The platform must address:

1. Limited early risk prediction.
2. Recurring production failures.
3. Manual testing overhead.
4. Dependency failures.
5. Insufficient application monitoring.
6. Deployment risks.
7. Complex application and business workflows.
8. Time-consuming root-cause investigation.
9. Application loading delays.
10. Email trigger failures.
11. Security vulnerabilities.
12. Insufficient logging.
13. Configuration and environment drift.
14. Unexpected downtime.
15. High operational maintenance costs.

The product must connect technical evidence with deployment decisions and business impact.

## 2. PRODUCT POSITIONING

Pre-Mortem AI is a unified, extensible DevSecOps control plane.

It must:

- Integrate with existing development tools.
- Orchestrate workflows through supported CI/CD providers.
- Provide a visual pipeline designer.
- Collect automated testing and security scan results.
- Manage and correlate vulnerabilities.
- Evaluate project and release risk.
- Enforce pre-deployment quality gates.
- Track deployments and rollback operations.
- Monitor application and dependency health.
- Investigate incidents using correlated evidence.
- Provide a natural-language AI DevOps Copilot.
- Send alerts and generate operational reports.

Do not attempt to replace every third-party DevOps tool internally.

Prefer secure adapters around proven external execution and monitoring systems.

## 3. NON-NEGOTIABLE DESIGN PRINCIPLES

1. Modular and extensible architecture.
2. Tool-agnostic connector framework.
3. Tenant isolation.
4. Project-level authorization.
5. Zero-trust AI access.
6. Data minimization.
7. Evidence-based AI responses.
8. Deterministic security and deployment policies.
9. Real database persistence.
10. No fabricated operational data.
11. No hardcoded production results.
12. Auditable changes and execution history.
13. Secure integration credentials.
14. Versioned pipelines and policies.
15. Clear integration health and verification status.
16. Graceful handling of unavailable integrations.
17. Scalable background processing.
18. Comprehensive automated testing.
19. Enterprise-grade monitoring of the platform itself.
20. Documented deployment and recovery procedures.

---

# PART B — TECHNOLOGY ARCHITECTURE

## 4. TECHNOLOGY STACK

### Frontend

- React
- TypeScript
- Vite
- Tailwind CSS
- shadcn/ui
- Lucide icons
- React Router
- TanStack Query
- React Hook Form
- Zod
- React Flow
- Recharts
- Socket.IO client

### Backend

- Node.js
- Express.js
- TypeScript
- REST API
- MongoDB
- Mongoose
- Redis
- BullMQ
- Socket.IO
- Pino
- Zod
- OpenAPI/Swagger

### AI architecture

- Provider-independent LLM adapter
- Private AI provider support
- Enterprise cloud AI provider support
- Hybrid provider routing
- AI Security Gateway
- Secure tool-calling framework
- Deterministic risk scoring engine
- Incident similarity and evidence retrieval
- Structured JSON validation
- AI output validation
- Model usage auditing

### Testing

- Vitest
- React Testing Library
- Supertest
- Playwright
- Connector contract tests
- Integration tests
- Security tests
- Performance tests

### Infrastructure

- Docker
- Docker Compose
- CI/CD configuration
- OpenTelemetry instrumentation
- Configurable object storage
- Encrypted secrets storage
- Environment-specific configuration

Use stable, compatible versions and document actual dependency choices.

## 5. REPOSITORY ARCHITECTURE

Create a TypeScript monorepo using a suitable workspace package manager.

Recommended structure:

premortem-ai/
- apps/
  - web/
  - api/
  - worker/
- packages/
  - shared/
  - ui/
  - connector-sdk/
  - ai-gateway/
  - risk-engine/
  - policy-engine/
  - event-schemas/
- connectors/
  - scm/
  - ci/
  - cd/
  - security/
  - monitoring/
  - notifications/
- infrastructure/
  - docker/
  - ci/
  - deployment/
- scripts/
- tests/
- docs/
  - MASTER_SPECIFICATION.md
  - IMPLEMENTATION_PLAN.md
  - DEVELOPMENT_STATUS.md
  - ARCHITECTURE_DECISIONS.md
  - REQUIREMENTS_TRACEABILITY.md
  - TEST_RESULTS.md
- docker-compose.yml
- .env.example
- README.md

Follow modular domain boundaries and avoid circular dependencies.

## 6. ENTERPRISE UI/UX

Create an original, professional SaaS interface inspired by the usability of leading DevOps platforms.

Use navy, slate, white and subtle indigo colors.

Implement:

- Collapsible sidebar
- Top navigation
- Global search
- Project selector
- Environment selector
- Notification center
- User profile menu
- Breadcrumbs
- Light and dark themes
- Advanced tables and filters
- Live status indicators
- Charts and trends
- Detail drawers
- Confirmation dialogs
- Responsive layouts
- Accessible forms
- Loading states
- Empty states
- Clear error states

Every implemented action must work.

Do not display fake functionality as if connected.

For future-phase modules, display a labeled unavailable state.

## 7. FINAL APPLICATION NAVIGATION

Create the following navigation structure:

### Overview
- Executive Dashboard
- Project Health
- Activity Feed

### Development
- Projects & Services
- SCM Repositories
- Integration Hub
- Pipeline Studio
- Pipeline Executions
- Builds & Tests

### Security
- Security Command Center
- Vulnerabilities
- Security Scans
- Security Policies
- Remediation Tracking

### Intelligence
- Pre-Mortem Risk Analysis
- AI DevOps Copilot
- AI Recommendations
- Change Impact Analysis

### Delivery
- Releases
- Deployments
- Approvals
- Deployment Verification
- Rollback History

### Operations
- Application Monitoring
- Logs & Traces
- Dependencies
- Workflow Observability
- Incidents
- Reliability Analytics

### Management
- Alerts & Notifications
- Reports
- Teams & Permissions
- Audit Logs
- Settings

Use coherent route naming and avoid duplicating business logic between modules.

---

# PART C — SECURITY FOUNDATION

## 8. AUTHENTICATION AND AUTHORIZATION

Implement:

- Login and logout
- Password reset and change
- Secure session management
- Refresh-token rotation
- Secure HTTP-only cookies
- CSRF defenses
- Account lockout and rate limiting
- User invitations
- User management
- Role assignments
- Project membership
- Environment-level permissions
- Authentication audit logs
- Optional OIDC/SSO adapter architecture

### Roles

- Super Admin
- Organization Admin
- Project Admin
- Developer
- QA Engineer
- Security Engineer
- DevOps/SRE Engineer
- Project Manager/Approver
- Viewer/Auditor

Enforce RBAC and tenant isolation server-side.

Never depend on frontend visibility to enforce authorization.

## 9. ZERO-TRUST AI SECURITY GATEWAY

This is a mandatory foundation of the application.

Never provide an AI model with unrestricted access to repositories, databases, logs, vulnerabilities, credentials or production infrastructure.

Create a centralized AI Security Gateway.

All AI model requests must pass through this gateway.

### Required gateway functions

1. Authenticate the requester.
2. Verify tenant and project permissions.
3. Identify the requested operation.
4. Classify the relevant data.
5. Select permitted evidence.
6. Apply data minimization.
7. Detect and redact secrets.
8. Enforce AI provider policies.
9. Route to an authorized model.
10. Validate output.
11. Record a secure audit event.
12. Return only authorized results.

### Data classification

Support:

- Public
- Internal
- Confidential
- Restricted

Data classification must be configurable by administrators.

Default behavior:

- Public: Approved AI providers may be used.
- Internal: Approved providers with minimum necessary context.
- Confidential: Private AI by default; external access requires explicitly approved policy.
- Restricted: No raw AI transfer by default. Use deterministic processing, authorized aggregation or narrowly approved private analysis.

### Never transmit raw secrets

Do not send:

- Passwords
- API keys
- Authentication tokens
- Private keys
- Unredacted connection strings
- Session secrets
- Unnecessary personal information

Secrets must remain in a secure secrets management system.

### AI provider modes

Implement:

1. Private/self-hosted AI.
2. Approved enterprise cloud AI.
3. Hybrid policy-based routing.

Each AI provider configuration must define:

- Provider name
- Model
- API endpoint
- Authentication configuration
- Approved data classifications
- Permitted regions
- Retention requirements
- Timeout settings
- Usage limits
- Health status

Never assume a provider offers zero retention or private processing without verifying its actual configuration and contract.

### AI tool access

Use explicitly registered backend tools.

Each tool must define:

- Name
- Purpose
- Input schema
- Output schema
- Required permissions
- Allowed projects/environments
- Rate limits
- Maximum response size
- Audit behavior

Start with read-only AI tools.

Never expose unrestricted shell execution, arbitrary SQL queries, secret retrieval, unbounded filesystem access or general-purpose network access.

### Prompt injection protection

Treat the following as untrusted:

- Repository content
- Application logs
- Scanner findings
- Incident descriptions
- Documentation
- Tool responses
- External API output

These inputs must not be allowed to override system instructions, permissions or authorization.

Use isolation of untrusted content, structured tool results, strict server-side authorization and output validation.

### AI audit requirements

Record:

- Requester
- Organization
- Project
- Operation
- Evidence identifiers
- Data classification
- Provider selected
- Policy decision
- Request timestamp
- Response status
- Sensitive-data blocking events

Avoid storing raw sensitive prompts and responses unnecessarily.

### Security failure behavior

If an AI operation violates policy, block it.

If the approved provider is unavailable, use an authorized fallback or a non-AI deterministic report.

Never bypass data classification policies.

---

# PART D — PLATFORM MODULES

## 10. PROJECT AND SERVICE MANAGEMENT

Users must be able to create and manage projects.

Capture:

- Project name
- Project code
- Description
- Application type
- Business department
- Technology stack
- Repository details
- Project owner
- Technical owner
- Business criticality
- Environments
- Service dependencies
- Reliability objectives
- Notification recipients
- Risk policies

Support Development, QA, UAT, Staging, Production and custom environments.

Create, update, archive and retrieve projects.

Maintain project-level audit history.

## 11. UNIVERSAL INTEGRATION MARKETPLACE

Build a connector framework that allows organizations to choose their own tools.

### SCM targets

- GitHub
- GitLab
- Bitbucket
- Azure Repos
- Additional Git-compatible providers

### CI/CD targets

- GitHub Actions
- Jenkins
- GitLab CI
- Azure Pipelines
- Harness
- Other systems through adapters

### Testing integrations

- JUnit-compatible reports
- Playwright
- Cypress
- Newman/Postman
- Other supported test frameworks

### Security integrations

- Semgrep
- SonarQube
- Checkmarx
- Trivy
- Gitleaks
- Snyk
- Checkov
- OWASP ZAP
- DefectDojo

### Monitoring integrations

- OpenTelemetry
- Prometheus
- Grafana-compatible data sources
- Datadog
- Other monitoring systems

### Notification integrations

- SMTP/email providers
- Microsoft Teams
- Slack
- Generic webhooks

### Connector requirements

Create a connector SDK with:

- Connection configuration
- Authentication
- Capability discovery
- Connection testing
- Webhook verification
- Event normalization
- Retry handling
- Timeout handling
- Rate-limit handling
- Connector status
- Structured errors
- Auditing

Do not assume all providers expose identical functionality.

Implement at least one real connector in each initial supported category before expanding.

External tools must be labeled configured, unconfigured, verified, failed or unavailable.

## 12. VISUAL PIPELINE STUDIO

Build a Harness-inspired visual pipeline designer using React Flow.

Allow users to:

- Create pipelines
- Edit pipelines
- Duplicate pipelines
- Version pipelines
- Configure triggers
- Add/remove stages
- Reorder stages
- Configure dependencies
- Configure parallel execution
- Configure conditions
- Configure retries and timeouts
- Define environment variables through approved secret references
- Configure manual approvals
- Configure failure policies
- Configure notifications
- Save reusable pipeline templates

### Stage types

- Source checkout
- Build
- Unit tests
- API tests
- Integration tests
- E2E tests
- Performance tests
- SAST scan
- SCA scan
- Secret scan
- IaC scan
- Container scan
- Custom quality check
- Pre-Mortem AI assessment
- Deployment readiness gate
- Manual approval
- Deployment
- Post-deployment verification
- Notification
- Custom approved API/webhook action

### Triggers

- Manual
- Push
- Pull request
- Merge
- Scheduled
- API
- Verified external webhook

### Pipeline execution console

Show:

- Pipeline run ID
- Project
- Repository
- Commit SHA
- Environment
- Trigger source
- Stage execution
- Start time
- Duration
- Current status
- Logs
- Artifacts
- Test results
- Security findings
- Failure details
- Retry count
- Approval history

Pipeline definitions must be persisted and versioned.

Use authorized external CI runners or isolated execution workers for code execution.

Do not execute arbitrary repository scripts inside the application API server.

## 13. SECURITY COMMAND CENTER

Build a native security console inspired by vulnerability management platforms such as DefectDojo.

### Automated scanning

On configured push, PR, merge, schedule or deployment events:

1. Receive SCM event.
2. Validate webhook.
3. Identify repository and commit.
4. Select configured scanners.
5. Trigger scans through authorized runners.
6. Collect scan results.
7. Validate report schema.
8. Normalize findings.
9. Deduplicate recurring findings.
10. Update vulnerability records.
11. Evaluate security policies.
12. Send configured notifications.
13. Update deployment readiness.

### Scan types

- SAST
- SCA
- Secret scanning
- IaC scanning
- Container scanning
- DAST where a suitable test environment is authorized

### Report ingestion

Support standardized formats such as SARIF and supported scanner-specific JSON/XML formats.

Define adapters for each supported report format.

### Finding attributes

- Finding ID
- Project
- Repository
- Commit
- Branch
- Scanner
- Rule ID
- Severity
- CVE/CWE where applicable
- Affected component
- Code location
- Evidence
- First seen
- Last seen
- Current status
- Assigned owner
- Recommended remediation

### Console functionality

- Vulnerability dashboard
- Severity distribution
- New and recurring findings
- Deduplication
- Finding assignment
- False-positive review
- Risk acceptance
- SLA tracking
- Resolution verification
- Scan comparison
- Vulnerability trends
- Findings export
- Historical scan reports

### Security notification engine

Send configurable emails for:

- New critical vulnerabilities
- Failed scans
- Reopened issues
- Overdue findings
- Policy violations
- Deployment blocks

Support recipient mapping, notification history, retry handling, suppression and email delivery status.

### DefectDojo integration

Provide an optional adapter for importing or synchronizing supported vulnerability findings with DefectDojo.

Do not make DefectDojo mandatory.

Preserve raw scanner reports in controlled storage and send only approved minimum evidence through the AI Gateway.

## 14. PRE-MORTEM AI RISK ENGINE

Build a deterministic risk assessment engine supported by explainable AI.

### Evidence sources

- Code changes
- Build outcomes
- Test results
- Security findings
- Deployment history
- Historical incidents
- Performance metrics
- Dependency status
- Configuration drift
- Business workflow failures

### Initial weighted scoring model

- Code changes: 20%
- Test quality: 20%
- Historical incidents: 15%
- Application performance: 15%
- Dependency health: 10%
- Deployment readiness: 10%
- Security and configuration: 10%

Normalize category risk to 0–100.

Calculate:

Overall Risk = Sum(Category Risk × Configured Weight)

Default risk categories:

- 0–24: Low
- 25–49: Moderate
- 50–74: High
- 75–100: Critical

Allow administrators to configure weights and thresholds.

### Required output

- Overall risk
- Severity
- Confidence
- Data completeness
- Evidence quality
- Contributing factors
- Potential failure scenarios
- Historical similarities
- Impact assessment
- Root-cause hypotheses
- Preventive recommendations
- Suggested tests
- Deployment readiness recommendation

Risk score, confidence, evidence completeness, severity and deployment gate status are different attributes. Do not combine them into one misleading value.

When evidence is missing, show an inconclusive or insufficient-evidence status.

AI must not invent findings or modify deterministic scores.

Maintain historical assessments and evaluate prediction quality against actual outcomes.

## 15. TEST AUTOMATION INTELLIGENCE

Implement a testing management module.

Features:

- Register test suites
- Connect existing test frameworks
- Trigger authorized CI test execution
- Ingest test reports
- View execution history
- Compare runs
- Detect flaky tests
- Track coverage
- Identify failed assertions
- Attach evidence
- Suggest additional tests
- Associate tests with changed modules
- Update deployment readiness

Testing categories:

- Unit
- API
- Integration
- UI
- E2E
- Performance
- Regression
- Contract

AI may recommend test additions but must not bypass mandatory tests.

## 16. DEPLOYMENT GOVERNANCE

Create a deployment management console.

Features:

- Release candidate registration
- Commit-to-release traceability
- Environment selection
- Deployment history
- Readiness assessments
- Security policy gates
- Test gates
- Required approvals
- Exception requests
- Deployment execution through configured providers
- Post-deployment verification
- Rollback integration
- Deployment notifications

### Deployment gate statuses

- Ready
- Ready with Warnings
- Approval Required
- Blocked
- Inconclusive

### Deployment execution statuses

- Pending
- Running
- Awaiting Approval
- Succeeded
- Failed
- Cancelled
- Rolled Back

Do not confuse execution success with verified application health.

Support rolling, canary, blue-green and progressive strategies through compatible CD providers.

Use deterministic policies for release enforcement.

Exception approvals must be scoped, time-limited and audited.

The AI must not independently authorize production actions.

## 17. APPLICATION OBSERVABILITY

Build a unified monitoring console.

Track:

- Application uptime
- Service availability
- API latency
- Error rates
- Request volume
- CPU
- Memory
- Database latency
- Queue backlog
- Background job failures
- Timeouts
- Application loading performance
- Recent deployment correlation

Support OpenTelemetry-compatible collection.

Display actual source, observation timestamp and data freshness.

Allow service-level reliability objectives and alert thresholds.

Never invent telemetry where none is configured.

## 18. SERVICE DEPENDENCY MAPPING

Implement a visual service dependency graph.

Include:

- Applications
- APIs
- Databases
- Queues
- Authentication services
- Email providers
- Internal services
- External dependencies

Record:

- Owner
- Environment
- Criticality
- Health status
- Last check
- Recent failures
- Related incidents
- Downstream dependencies

Show potential cascading impact.

Distinguish confirmed service relationships from inferred relationships.

Implement safe, allowlisted health checks with SSRF protection.

## 19. BUSINESS WORKFLOW OBSERVABILITY

Support visual workflow modeling and tracking.

Examples:

- Employee onboarding
- Attendance synchronization
- Purchase order approval
- Email notifications
- Invoice processing
- Payment processing
- User registration
- Password reset

Track workflow versions and executions.

For each step capture:

- Status
- Duration
- Correlation ID
- Related service
- Error details
- Retry attempts
- Timeout
- Business impact

Identify the failed or delayed workflow step from actual instrumentation and events.

Do not infer successful business completion merely because an HTTP request succeeded.

## 20. LOG ANALYSIS AND INCIDENT MANAGEMENT

Build centralized log analysis.

Features:

- Log ingestion
- Search
- Severity filtering
- Project/environment filtering
- Correlation ID filtering
- Error grouping
- Duplicate detection
- Error-frequency trends
- Historical incident matching
- Secure retention
- Sensitive-data redaction

### Incident management

- Create incident
- Assign owner
- Set severity
- Update status
- Record timeline
- Attach evidence
- Document hypotheses
- Confirm root cause
- Record corrective action
- Verify resolution
- Close or reopen incident

### Root-cause analysis

Correlate:

- Logs
- Metrics
- Traces
- Deployments
- Code changes
- Configuration changes
- Dependencies
- Historical incidents

Generate explainable hypotheses.

Never label a root cause confirmed without validating evidence.

## 21. EMAIL FAILURE INTELLIGENCE

Monitor email-related workflows.

Track:

- Trigger event
- Job creation
- Queue processing
- SMTP/API submission
- Provider acceptance
- Delivery callbacks
- Retry attempts
- Failure reasons
- Dead-letter events

Statuses:

- Not triggered
- Pending
- Submission failed
- Provider accepted
- Delivered
- Bounced
- Unknown

Do not interpret provider acceptance as confirmed delivery.

Detect recurring delivery problems and configuration issues.

Support authorized safe retries with idempotency controls.

## 22. AI DEVOPS COPILOT

Create a conversational AI assistant accessible from the entire platform.

Users should ask questions in simple English.

### Example questions

- Is my deployment completed?
- Why did my pipeline fail?
- Why is my application slow?
- What is the current production health?
- What errors occurred today?
- Why are emails not triggering?
- Are critical vulnerabilities present?
- What changed in the last release?
- Is this build safe to deploy?
- Which services are unavailable?
- What is the likely root cause?
- What should I fix first?
- Which application has the highest risk?

### Copilot capabilities

- Context-aware project selection
- Environment selection
- Conversation history
- Suggested prompts
- Authorized retrieval
- Cross-system correlation
- Evidence-linked answers
- Root-cause hypotheses
- Recommendations
- Source navigation
- Report export
- Authorized email sharing

### Answer structure

Every operational answer must provide:

1. Direct answer.
2. Relevant current status.
3. Supporting evidence.
4. Possible cause.
5. Confidence and limitations.
6. Recommended next actions.
7. Links to authorized source records.

All tool access must pass through backend authorization and the AI Security Gateway.

The initial Copilot must use read-only tools.

Never permit the AI to independently deploy, rollback, change permissions, modify security policies or execute arbitrary commands.

## 23. AI RECOMMENDATIONS AND RUNBOOKS

Create a recommendation management system.

Each recommendation must have:

- Title
- Description
- Related finding
- Evidence
- Proposed solution
- Priority
- Owner
- Due date
- Status
- Verification result

Support statuses such as:

- Suggested
- Accepted
- In Progress
- Implemented
- Rejected
- Verified

Maintain a searchable incident knowledge base.

Allow approved runbooks and reviewed remediation procedures.

Sensitive operations require separate explicit authorization.

## 24. ALERTS AND NOTIFICATIONS

Support:

- In-app alerts
- Email
- Teams integration
- Slack integration
- Configurable webhooks

Trigger notifications for:

- Critical risks
- Build failures
- Test failures
- SAST findings
- Scan failures
- Deployment blocks
- Deployment failures
- Application outages
- Performance degradation
- Dependency outages
- Email failures
- Overdue incidents
- Pending approvals

Implement deduplication, throttling, retry, escalation, recipient mapping and audit history.

## 25. REPORTS AND ANALYTICS

Generate:

- Project health report
- Risk assessment report
- Deployment readiness report
- Pipeline execution report
- Security vulnerability report
- Remediation status report
- Test execution report
- Application health report
- Dependency availability report
- Incident RCA report
- Workflow performance report
- Reliability/SLO report
- Software delivery performance report
- AI recommendation report

Support:

- Date filters
- Project filters
- Environment filters
- Severity filters
- PDF export
- CSV export
- Report history
- Scheduled reporting
- Authorized email distribution

Reports must include evidence sources, generation time and known limitations.

---

# PART E — DATA, APIs AND OPERATIONS

## 26. DATABASE DESIGN

Use MongoDB with Mongoose for transactional application metadata.

Create domain models for:

### Identity
- tenants
- users
- roles
- memberships
- sessions
- auditLogs

### Projects
- projects
- services
- environments
- integrations
- connectorConfigurations

### Pipelines
- pipelineDefinitions
- pipelineVersions
- pipelineExecutions
- stageExecutions
- builds
- artifacts

### Security
- securityScans
- securityFindings
- findingOccurrences
- securityExceptions
- remediationTasks
- securityPolicies

### AI
- analysisRuns
- riskAssessments
- riskFindings
- evidenceReferences
- recommendations
- aiConversations
- aiMessages
- aiPolicyDecisions

### Deployment and testing
- releases
- deployments
- deploymentApprovals
- deploymentPolicies
- testSuites
- testRuns

### Operations
- telemetrySources
- monitoringMetadata
- serviceDependencies
- dependencyChecks
- incidents
- incidentEvents
- workflowDefinitions
- workflowExecutions
- alerts
- notifications
- runbooks
- generatedReports
- ingestionJobs

Use compound indexes, validation and retention policies.

Do not store unlimited high-volume telemetry in MongoDB by default.

Allow integration with specialized metrics, log and trace storage systems.

Keep raw large scanner reports and artifacts in controlled object storage when appropriate.

## 27. API DESIGN

Create versioned REST APIs.

Core endpoint groups:

- /api/v1/auth
- /api/v1/users
- /api/v1/projects
- /api/v1/environments
- /api/v1/integrations
- /api/v1/pipelines
- /api/v1/executions
- /api/v1/builds
- /api/v1/tests
- /api/v1/security
- /api/v1/risks
- /api/v1/deployments
- /api/v1/monitoring
- /api/v1/logs
- /api/v1/dependencies
- /api/v1/workflows
- /api/v1/incidents
- /api/v1/ai
- /api/v1/recommendations
- /api/v1/alerts
- /api/v1/reports
- /api/v1/audit

Document APIs using OpenAPI.

All routes require appropriate authentication, authorization, validation, pagination and error handling.

## 28. BACKGROUND WORKERS

Use Redis and BullMQ.

Create queues for:

- SCM processing
- CI event processing
- Security scans
- Scan report ingestion
- Risk assessment
- AI analysis
- Deployment status synchronization
- Dependency checks
- Monitoring correlation
- Incident processing
- Report generation
- Notification delivery

Implement:

- Unique job IDs
- Progress tracking
- Retry policies
- Exponential backoff
- Timeouts
- Dead-letter handling
- Idempotency
- Failed-job inspection
- Worker health monitoring
- Auditability

## 29. COMMON CORRELATION MODEL

Associate operational evidence using:

- Organization ID
- Project ID
- Service ID
- Environment ID
- Repository ID
- Commit SHA
- Pipeline execution ID
- Deployment ID
- Scan execution ID
- Trace ID
- Correlation ID
- Timestamp

Use these relationships to connect code changes, builds, vulnerabilities, deployments, incidents and monitoring events.

Maintain traceable evidence identifiers.

---

# PART F — DEVELOPMENT AND QUALITY

## 30. IMPLEMENTATION PHASES

Develop the application in eight phases.

### PHASE 1 — FOUNDATION AND SECURITY

Implement:

- Monorepo
- Frontend and backend setup
- MongoDB and Redis connectivity
- Authentication
- RBAC and tenant isolation
- Project CRUD
- Environment management
- Enterprise UI shell
- Basic dashboard
- Security architecture
- AI data classification schema
- Secret storage interfaces
- Audit logging foundation
- Docker Compose
- Automated foundation tests

### PHASE 2 — CONNECTORS AND PIPELINES

Implement:

- Connector SDK
- Integration Hub
- GitHub SCM connector
- GitHub Actions connector
- Secure webhook handling
- Pipeline CRUD
- Visual pipeline builder
- Execution status synchronization
- Execution history
- Logs and stage details
- Connector contract tests

### PHASE 3 — SECURITY COMMAND CENTER

Implement:

- Semgrep integration
- Trivy integration
- Gitleaks integration
- Scan orchestration
- SARIF/JSON ingestion
- Finding normalization
- Deduplication
- Vulnerability console
- Finding assignment
- Remediation tracking
- Security email alerts
- Security policy checks
- Optional DefectDojo integration

### PHASE 4 — CORE AI INTELLIGENCE

Implement:

- Complete AI Security Gateway
- Provider routing
- Authorization-aware retrieval
- Secret redaction
- Risk scoring engine
- Evidence correlation
- Risk assessment history
- Incident similarity
- AI-generated preventive recommendations
- Risk dashboards
- Risk evaluation tests

### PHASE 5 — TESTING AND DEPLOYMENTS

Implement:

- Test result ingestion
- Test suite management
- Deployment readiness
- Approval workflows
- Policy enforcement
- Deployment orchestration
- Deployment status
- Post-deployment verification
- Rollback integration
- Deployment history
- End-to-end release tests

### PHASE 6 — OBSERVABILITY AND INCIDENTS

Implement:

- Monitoring integration
- Logs and trace ingestion
- Service health
- Dependency mapping
- Incident management
- Root-cause correlation
- Email failure monitoring
- Business workflow tracing
- Alerting
- Operational dashboards

### PHASE 7 — AI COPILOT AND ANALYTICS

Implement:

- AI chat interface
- Secure read-only AI tools
- Natural-language investigations
- Evidence-linked answers
- Conversation history
- Cross-tool correlation
- AI runbooks
- Reports and analytics
- SLO and delivery metrics
- Copilot security tests

### PHASE 8 — PRODUCTION HARDENING

Implement:

- Security assessment
- Prompt-injection testing
- Tenant isolation verification
- Authorization testing
- Vulnerability remediation
- Load testing
- Recovery testing
- Backup validation
- Production configuration
- CI/CD for Pre-Mortem AI
- Deployment documentation
- Monitoring and incident response for the platform
- Final acceptance testing

## 31. DEVELOPMENT RULES

Follow these rules throughout the project:

1. Maintain the master specification.
2. Keep a traceable implementation backlog.
3. Do not remove requirements without explicit approval.
4. Work phase by phase.
5. Inspect existing code before changes.
6. Prefer complete working vertical features.
7. Never mark mock integrations as production-ready.
8. Use real backend persistence.
9. Validate inputs at API boundaries.
10. Enforce authorization server-side.
11. Write unit and integration tests.
12. Execute relevant tests.
13. Record actual test results.
14. Preserve working functionality.
15. Document limitations.
16. Update architecture decisions.
17. Never fabricate integration results.
18. Never claim production readiness without verification.
19. Do not expose credentials in source code, logs or AI prompts.
20. Do not proceed past critical failed acceptance criteria.

## 32. PHASE ACCEPTANCE REPORT

After each phase, provide:

- Features implemented
- Files created or modified
- Database changes
- APIs implemented
- Integrations configured
- Integrations verified
- Tests executed
- Test results
- Security checks completed
- Known limitations
- Setup instructions
- Next-phase dependencies

Maintain DEVELOPMENT_STATUS.md and TEST_RESULTS.md.

## 33. FINAL ACCEPTANCE CRITERIA

The platform must demonstrate:

1. Secure authentication.
2. Enforced multi-tenant isolation.
3. Persistent project management.
4. Working configured SCM integration.
5. Working configured CI integration.
6. Persistent visual pipeline definitions.
7. Real pipeline execution tracking.
8. Automated security scan ingestion.
9. Functional vulnerability management.
10. Functional email notifications.
11. Evidence-based risk scoring.
12. Secure AI provider routing.
13. Data minimization and secret protection.
14. Deterministic deployment policies.
15. Controlled approval workflows.
16. Real test report ingestion.
17. Deployment status tracking.
18. Actual application telemetry ingestion.
19. Service and dependency monitoring.
20. Incident investigation and RCA.
21. Business workflow correlation where instrumented.
22. Permission-controlled AI Copilot.
23. Downloadable reports.
24. Functional audit trails.
25. Verified automated tests.
26. Docker-based local execution.
27. Documented recovery and deployment procedures.

A feature is not complete simply because a page exists.

It must work through its full backend execution path and pass applicable acceptance tests.

## 34. FIRST IMPLEMENTATION INSTRUCTION

Start with Phase 1 only.

Before writing code:

1. Create an architecture overview.
2. Define the security trust boundaries.
3. Create the data classification model.
4. Define project and tenant authorization.
5. Create the initial database models.
6. Produce the repository structure.
7. Record technical decisions.

Then implement the complete Phase 1 working application.

At the end:

- Run the application.
- Execute automated tests.
- Verify authentication.
- Verify tenant isolation.
- Verify project persistence.
- Verify environment management.
- Verify frontend/backend integration.
- Provide the phase completion report.

Keep all remaining phases in the implementation backlog.

**Begin Phase 1 now.**