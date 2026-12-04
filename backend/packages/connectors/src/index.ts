import { ConnectorRegistry } from "./registry";
import { githubCiDefinition } from "./github/ci";
import { githubScmDefinition } from "./github/scm";

/**
 * Built-in connector registry. Providers register here at boot; the
 * marketplace catalog and integration routes read from this instance.
 */
export const connectorRegistry = new ConnectorRegistry();

connectorRegistry.register(githubScmDefinition);
connectorRegistry.register(githubCiDefinition);

export * from "./types";
export * from "./errors";
export * from "./registry";
export * from "./http";
export * from "./scanner/types";
export * from "./scanner/definitions";
export * from "./scanner/parseSarif";
export * from "./scanner/parseTrivy";
export * from "./scanner/parseGitleaks";
export { githubScmDefinition } from "./github/scm";
export { githubCiDefinition, mapCiStatus } from "./github/ci";
export {
  verifyGitHubWebhookSignature,
  parseGitHubWebhookEvent,
} from "./github/webhook";
