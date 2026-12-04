import { DataClassification, ProviderMode } from "./enums";

/**
 * Default AI data-classification policy (spec §9). Applied to every tenant
 * until an administrator overrides it. The AI Security Gateway (Phase 4)
 * consumes the effective per-tenant policy; nothing in this file grants
 * access by itself.
 */
export interface ClassificationRule {
  level: DataClassification;
  label: string;
  description: string;
  /** Provider mode used when this classification is the highest in context. */
  defaultProviderMode: ProviderMode;
  /** Provider modes an administrator may route this classification to. */
  allowedProviderModes: ProviderMode[];
  /** Whether raw content may ever leave the platform toward an AI provider. */
  allowRawTransfer: boolean;
}

export const DEFAULT_CLASSIFICATION_POLICY: Record<
  DataClassification,
  ClassificationRule
> = {
  PUBLIC: {
    level: "PUBLIC",
    label: "Public",
    description:
      "Information approved for public distribution. Approved AI providers may be used.",
    defaultProviderMode: "ENTERPRISE_CLOUD",
    allowedProviderModes: ["PRIVATE", "ENTERPRISE_CLOUD", "HYBRID"],
    allowRawTransfer: true,
  },
  INTERNAL: {
    level: "INTERNAL",
    label: "Internal",
    description:
      "Organization-internal information. Approved providers with minimum necessary context.",
    defaultProviderMode: "ENTERPRISE_CLOUD",
    allowedProviderModes: ["PRIVATE", "ENTERPRISE_CLOUD", "HYBRID"],
    allowRawTransfer: true,
  },
  CONFIDENTIAL: {
    level: "CONFIDENTIAL",
    label: "Confidential",
    description:
      "Sensitive information. Private AI by default; external access requires an explicitly approved policy.",
    defaultProviderMode: "PRIVATE",
    allowedProviderModes: ["PRIVATE"],
    allowRawTransfer: false,
  },
  RESTRICTED: {
    level: "RESTRICTED",
    label: "Restricted",
    description:
      "Highly sensitive information. No raw AI transfer; deterministic processing or narrowly approved private analysis only.",
    defaultProviderMode: "NONE",
    allowedProviderModes: ["NONE"],
    allowRawTransfer: false,
  },
};

/** Authentication hardening limits (spec §8). */
export const AUTH_LIMITS = {
  /** Consecutive failed logins before the account is locked. */
  MAX_FAILED_LOGINS: 5,
  /** Account lock duration after exceeding MAX_FAILED_LOGINS. */
  LOCKOUT_MINUTES: 15,
  /** Login endpoint rate limit per IP (windowMinutes / maxRequests). */
  LOGIN_RATE_WINDOW_MINUTES: 15,
  LOGIN_RATE_MAX_REQUESTS: 10,
  /** General authenticated API rate limit per IP. */
  API_RATE_WINDOW_MINUTES: 15,
  API_RATE_MAX_REQUESTS: 300,
  /** Minimum password length accepted by the platform. */
  MIN_PASSWORD_LENGTH: 12,
};

export const PAGINATION = {
  DEFAULT_PAGE_SIZE: 20,
  MAX_PAGE_SIZE: 100,
} as const;

/** Minimum password length accepted by the platform (top-level alias). */
export const MIN_PASSWORD_LENGTH = AUTH_LIMITS.MIN_PASSWORD_LENGTH;

export const PLATFORM = {
  NAME: "Pre-Mortem AI",
  VERSION: "0.1.0",
} as const;
