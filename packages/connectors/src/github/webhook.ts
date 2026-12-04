import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * GitHub webhook handling: HMAC-SHA256 signature verification (X-Hub-Signature-256)
 * and event parsing. Untrusted payloads are rejected outright (spec §6 rule 5).
 */

export function verifyGitHubWebhookSignature(
  rawBody: Buffer | string,
  signatureHeader: string | undefined,
  secret: string,
): boolean {
  if (!signatureHeader || !secret) return false;
  const parts = signatureHeader.split("=");
  if (parts.length !== 2 || parts[0] !== "sha256") return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  let provided: Buffer;
  try {
    provided = Buffer.from(parts[1], "hex");
  } catch {
    return false;
  }
  if (expected.length !== provided.length) return false;
  return timingSafeEqual(expected, provided);
}

export interface ParsedGitHubWebhook {
  eventType: string;
  deliveryId?: string;
  payload: unknown;
}

/** Event types the API ingests (push / pull-request / merge flows). */
export const SUPPORTED_EVENTS = [
  "push",
  "pull_request",
  "pull_request_review",
] as const;

export type SupportedGitHubEvent = (typeof SUPPORTED_EVENTS)[number];

export function parseGitHubWebhookEvent(
  headers: Record<string, string>,
  rawBody: Buffer,
): ParsedGitHubWebhook | null {
  const eventType = headers["x-github-event"];
  if (!eventType) return null;
  let payload: unknown = null;
  try {
    payload = rawBody.length > 0 ? JSON.parse(rawBody.toString("utf8")) : null;
  } catch {
    return null;
  }
  return {
    eventType,
    deliveryId: headers["x-github-delivery"],
    payload,
  };
}
