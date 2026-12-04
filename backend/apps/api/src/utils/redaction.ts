/**
 * Sensitive-data redaction for ingested telemetry (spec §6 rule 19 and
 * Phase 6 "sensitive-data redaction"). Applied server-side before anything
 * touches the log store, so credentials can never be persisted in plaintext.
 */

const SENSITIVE_KEY_PATTERN =
  /(password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|authorization|cookie|session|private[_-]?key|client[_-]?secret)/i;

/** Look-alike credential shapes, replaced with [REDACTED]. */
const REDACTION_PATTERNS: RegExp[] = [
  // JWT (three base64url segments)
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
  // Bearer / Basic authorization values
  /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,
  /\bBasic\s+[A-Za-z0-9+/=]+/gi,
  // key=value style secrets (querystrings, headers, logs)
  /((?:authorization|password|passwd|pwd|secret|token|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|private[_-]?key)\s*[:=]\s*)[^\s"',;}]+/gi,
  // "key": "value" JSON style secrets
  /("(?:authorization|password|passwd|pwd|secret|token|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|private[_-]?key)"\s*:\s*")[^"]*/gi,
  // PEM private keys
  /-----BEGIN[A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END[A-Z0-9 ]*PRIVATE KEY-----/gi,
  // AWS access keys
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  // GitHub tokens
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  // Slack tokens
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  // Generic high-entropy hex/b64 secrets at least 32 chars
  /\b[A-Fa-f0-9]{32,}\b/g,
];

export interface RedactionResult {
  value: string;
  redacted: boolean;
}

/** Redacts known credential shapes inside a single string. */
export function redactText(text: string): RedactionResult {
  let out = text;
  for (const pattern of REDACTION_PATTERNS) {
    const next = out.replace(pattern, (match: string, group1?: string) =>
      group1 ? `${group1}[REDACTED]` : "[REDACTED]",
    );
    if (next !== out) {
      out = next;
    }
  }
  return { value: out, redacted: out !== text };
}

/**
 * Recursively redacts values inside structured fields. Values under
 * sensitive-sounding keys are redacted wholesale; values elsewhere are
 * scanned for credential shapes.
 */
export function redactStructured(value: unknown): {
  value: unknown;
  redacted: boolean;
} {
  if (typeof value === "string") {
    return redactText(value);
  }
  if (Array.isArray(value)) {
    let changed = false;
    const items = value.map((item) => {
      const result = redactStructured(item);
      if (result.redacted) changed = true;
      return result.value;
    });
    return { value: items, redacted: changed };
  }
  if (value !== null && typeof value === "object") {
    let changed = false;
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        if (item === undefined || item === null) {
          out[key] = item;
          continue;
        }
        out[key] = "[REDACTED]";
        changed = true;
        continue;
      }
      const result = redactStructured(item);
      if (result.redacted) changed = true;
      out[key] = result.value;
    }
    return { value: out, redacted: changed };
  }
  return { value, redacted: false };
}
