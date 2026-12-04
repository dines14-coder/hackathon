import rateLimit from "express-rate-limit";
import { AUTH_LIMITS } from "@premortem/shared";

/**
 * In-process rate limiting (ADR-012). Login is heavily constrained; the
 * general API limiter is generous enough for normal use. Upgrade to the
 * Redis store when the API runs on multiple instances (Phase 8).
 */
export const loginLimiter = rateLimit({
  windowMs: AUTH_LIMITS.LOGIN_RATE_WINDOW_MINUTES * 60 * 1000,
  max: AUTH_LIMITS.LOGIN_RATE_MAX_REQUESTS,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: {
      code: "TOO_MANY_REQUESTS",
      message: "Too many login attempts from this address, try again later",
    },
  },
});

export const apiLimiter = rateLimit({
  windowMs: AUTH_LIMITS.API_RATE_WINDOW_MINUTES * 60 * 1000,
  max: AUTH_LIMITS.API_RATE_MAX_REQUESTS,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: { code: "TOO_MANY_REQUESTS", message: "Too many requests" },
  },
});

export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: { code: "TOO_MANY_REQUESTS", message: "Too many requests" },
  },
});
