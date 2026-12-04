import { Permission, Role } from "@premortem/shared";

/** Authenticated request context attached by the authenticate middleware. */
export interface AuthContext {
  userId: string;
  email: string;
  tenantId: string;
  /** Organization-level role (authoritative — read from DB, not the token). */
  role: Role;
  sessionId: string;
  permissions: Set<Permission>;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthContext;
      /** Payload produced by the validate() middleware. */
      validated?: unknown;
    }
  }
}

export function clientMeta(req: {
  ip?: string;
  headers: Record<string, string | string[] | undefined>;
}): { ip?: string; userAgent?: string } {
  const ua = req.headers["user-agent"];
  return {
    ip: req.ip,
    userAgent: Array.isArray(ua) ? ua[0] : ua,
  };
}
