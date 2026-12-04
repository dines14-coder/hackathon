import pino from "pino";

let logger: pino.Logger;

/**
 * Sensitive paths are redacted from every log record — tokens, passwords and
 * secrets must never reach stdout, files or log aggregators (gap 8). The
 * list mirrors the API logger (apps/api/src/logger.ts): if one list changes,
 * the other must change too.
 */
const REDACT_PATHS = [
  "req.headers.authorization",
  "req.headers.cookie",
  'req.headers["x-bootstrap-token"]',
  // Top-level occurrences (pino's "*" wildcard matches nested paths only).
  "password",
  "passwordHash",
  "accessToken",
  "refreshToken",
  "csrfToken",
  "token",
  "tokenHash",
  "secret",
  "ciphertext",
  "authTag",
  "iv",
  "masterKeyHex",
  // Nested occurrences anywhere in a record.
  "*.password",
  "*.passwordHash",
  "*.accessToken",
  "*.refreshToken",
  "*.csrfToken",
  "*.token",
  "*.tokenHash",
  "*.secret",
  "*.ciphertext",
  "*.authTag",
  "*.iv",
  "*.masterKeyHex",
];

export function createLogger(
  level: string = "info",
  stream?: pino.DestinationStream,
): pino.Logger {
  logger = pino(
    {
      level,
      base: { service: "premortem-worker" },
      timestamp: pino.stdTimeFunctions.isoTime,
      redact: { paths: REDACT_PATHS, censor: "[REDACTED]" },
    },
    stream,
  );
  return logger;
}

/** Returns the process-wide logger. */
export function getLogger(): pino.Logger {
  if (!logger) {
    logger = pino({
      level: "info",
      redact: { paths: REDACT_PATHS, censor: "[REDACTED]" },
    });
  }
  return logger;
}
