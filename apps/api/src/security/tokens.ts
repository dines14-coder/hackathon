import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import { Role } from "@premortem/shared";
import { AppConfig } from "../config";

export interface AccessTokenClaims {
  sub: string;
  tenantId: string;
  sid: string;
  role: Role;
}

export interface TokenPair {
  accessToken: string;
  /** Refresh token value sent to the client (stored hashed server-side). */
  refreshToken: string;
  refreshTokenHash: string;
  csrfToken: string;
  csrfHash: string;
  refreshExpiresAt: Date;
}

export class TokenService {
  constructor(private readonly config: AppConfig) {}

  signAccessToken(claims: AccessTokenClaims): string {
    return jwt.sign(claims, this.config.JWT_SECRET, {
      algorithm: "HS256",
      expiresIn: `${this.config.JWT_ACCESS_TTL_MINUTES}m`,
      issuer: "premortem-ai",
    });
  }

  verifyAccessToken(token: string): AccessTokenClaims {
    const payload = jwt.verify(token, this.config.JWT_SECRET, {
      algorithms: ["HS256"],
      issuer: "premortem-ai",
    });
    return payload as AccessTokenClaims;
  }

  /**
   * Creates a full token pair: opaque refresh token (random 256 bits, stored
   * as a SHA-256 hash), a CSRF token (double-submit pattern) and the expiry.
   */
  createTokenPair(): TokenPair {
    const refreshToken = crypto.randomBytes(32).toString("base64url");
    const csrfToken = crypto.randomBytes(24).toString("base64url");
    const refreshExpiresAt = new Date(
      Date.now() + this.config.JWT_REFRESH_TTL_DAYS * 24 * 60 * 60 * 1000,
    );
    return {
      accessToken: "",
      refreshToken,
      refreshTokenHash: hashToken(refreshToken),
      csrfToken,
      csrfHash: hashToken(csrfToken),
      refreshExpiresAt,
    };
  }

  signFullPair(claims: AccessTokenClaims): TokenPair {
    const pair = this.createTokenPair();
    pair.accessToken = this.signAccessToken(claims);
    return pair;
  }
}

export function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

/** Constant-time comparison of two hex digest strings. */
export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}
