import { Router, Response } from "express";
import { z } from "zod";
import { changePasswordSchema, forgotPasswordSchema, loginSchema, registerSchema, resetPasswordSchema } from "@premortem/shared";
import { AppConfig } from "../config";
import { ApiError, asyncHandler } from "../errors";
import { clientMeta } from "../middleware/requestContext";
import { validate } from "../middleware/validation";
import { loginLimiter, authLimiter } from "../middleware/rateLimits";
import { createAuthenticate } from "../middleware/authenticate";
import { AuthService } from "../services/authService";
import { AuditService } from "../services/auditService";
import { Db } from "../repos";
import { TokenService } from "../security/tokens";

export const REFRESH_COOKIE = "pmrt";

export function setRefreshCookie(res: Response, token: string, config: AppConfig): void {
  res.cookie(REFRESH_COOKIE, token, {
    httpOnly: true,
    secure: config.COOKIE_SECURE,
    sameSite: "lax",
    path: "/api/v1/auth",
    maxAge: config.JWT_REFRESH_TTL_DAYS * 24 * 60 * 60 * 1000,
  });
}

export function clearRefreshCookie(res: Response, config: AppConfig): void {
  res.clearCookie(REFRESH_COOKIE, {
    httpOnly: true,
    secure: config.COOKIE_SECURE,
    sameSite: "lax",
    path: "/api/v1/auth",
  });
}

const acceptInviteSchema = registerSchema
  .omit({ email: true, inviteToken: true })
  .extend({ token: z.string().min(32).max(256) });

export function createAuthRouter(deps: {
  db: Db;
  config: AppConfig;
  tokens: TokenService;
  auth: AuthService;
  audit: AuditService;
}): Router {
  const { db, config, tokens, auth } = deps;
  const router = Router();
  const authenticate = createAuthenticate(db, tokens);

  router.post(
    "/register",
    loginLimiter,
    validate(registerSchema, "body"),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof registerSchema>;
      if (body.inviteToken) {
        // Invitation registration goes through /accept-invite.
        throw ApiError.badRequest(
          "Use /auth/accept-invite to register with an invitation",
        );
      }
      const result = await auth.registerFirstUser(
        {
          name: body.name,
          email: body.email,
          password: body.password,
        },
        req.header("x-bootstrap-token") ?? undefined,
      );
      setRefreshCookie(res, result.refreshToken, config);
      res.status(201).json({
        user: result.user,
        accessToken: result.accessToken,
        csrfToken: result.csrfToken,
        expiresInSeconds: result.expiresInSeconds,
        tenants: result.tenants,
      });
    }),
  );

  router.post(
    "/login",
    loginLimiter,
    validate(loginSchema, "body"),
    asyncHandler(async (req, res) => {
      const result = await auth.login(req.body as z.infer<typeof loginSchema>, clientMeta(req));
      setRefreshCookie(res, result.refreshToken, config);
      res.json({
        user: result.user,
        accessToken: result.accessToken,
        csrfToken: result.csrfToken,
        expiresInSeconds: result.expiresInSeconds,
        tenants: result.tenants,
      });
    }),
  );

  router.post(
    "/refresh",
    authLimiter,
    asyncHandler(async (req, res) => {
      const refreshToken = req.cookies?.[REFRESH_COOKIE] as string | undefined;
      const csrfToken = req.header("x-csrf-token") ?? "";
      if (!refreshToken) {
        throw ApiError.unauthorized("No session cookie present");
      }
      const result = await auth.refresh(refreshToken, csrfToken, clientMeta(req));
      setRefreshCookie(res, result.refreshToken, config);
      res.json(result);
    }),
  );

  router.post(
    "/logout",
    asyncHandler(async (req, res) => {
      const refreshToken = req.cookies?.[REFRESH_COOKIE] as string | undefined;
      const csrfToken = req.header("x-csrf-token") ?? "";
      if (refreshToken) {
        await auth.logout(refreshToken, csrfToken, clientMeta(req));
      }
      clearRefreshCookie(res, config);
      res.status(204).end();
    }),
  );

  router.post(
    "/forgot-password",
    loginLimiter,
    validate(forgotPasswordSchema, "body"),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof forgotPasswordSchema>;
      const devToken = await auth.forgotPassword(body.email);
      // Uniform response — account existence is never revealed.
      const payload: Record<string, unknown> = {
        message:
          "If an account with that email exists, a reset link has been recorded for delivery.",
      };
      if (devToken) {
        payload.devResetToken = devToken;
        payload.note =
          "development mode: no SMTP connector yet, use this token at /auth/reset-password";
      }
      res.json(payload);
    }),
  );

  router.post(
    "/reset-password",
    loginLimiter,
    validate(resetPasswordSchema, "body"),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof resetPasswordSchema>;
      await auth.resetPassword({ token: body.token, password: body.password });
      res.json({ message: "Password has been reset. Please log in." });
    }),
  );

  router.post(
    "/change-password",
    authenticate,
    validate(changePasswordSchema, "body"),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof changePasswordSchema>;
      const authCtx = req.auth!;
      await auth.changePassword(
        { sub: authCtx.userId, tenantId: authCtx.tenantId, sid: authCtx.sessionId, role: authCtx.role },
        { currentPassword: body.currentPassword, newPassword: body.newPassword },
        clientMeta(req),
      );
      res.json({ message: "Password changed. Other sessions were signed out." });
    }),
  );

  router.post(
    "/accept-invite",
    loginLimiter,
    validate(acceptInviteSchema, "body"),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof acceptInviteSchema>;
      const result = await auth.acceptInvite(
        { token: body.token, name: body.name, password: body.password },
        clientMeta(req),
      );
      setRefreshCookie(res, result.refreshToken, config);
      res.status(201).json({
        user: result.user,
        accessToken: result.accessToken,
        csrfToken: result.csrfToken,
        expiresInSeconds: result.expiresInSeconds,
        tenants: result.tenants,
      });
    }),
  );

  return router;
}
