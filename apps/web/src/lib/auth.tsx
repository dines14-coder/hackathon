import {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { Permission } from "@premortem/shared";
import {
  ApiError,
  apiFetch,
  AuthPayload,
  clearTokens,
  getCsrfToken,
  hasPersistedSession,
  onSignedOut,
  refreshSession,
  storeTokens,
} from "./api";

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  status: string;
  role: string;
  permissions: Permission[];
  tenantId: string;
  tenantName: string;
}

interface AuthContextValue {
  user: SessionUser | null;
  status: "loading" | "authenticated" | "anonymous";
  login(email: string, password: string): Promise<SessionUser>;
  register(input: {
    name: string;
    email: string;
    password: string;
    bootstrapToken?: string;
  }): Promise<SessionUser>;
  acceptInvite(input: {
    token: string;
    name: string;
    password: string;
  }): Promise<SessionUser>;
  logout(): Promise<void>;
  changePassword(currentPassword: string, newPassword: string): Promise<void>;
  hasPermission(permission: Permission): boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function toSessionUser(payload: AuthPayload): SessionUser {
  return {
    ...payload.user,
    permissions: payload.user.permissions as Permission[],
  };
}

async function completeAuth(payload: AuthPayload): Promise<SessionUser> {
  storeTokens(payload.accessToken, payload.csrfToken);
  return toSessionUser(payload);
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [status, setStatus] = useState<"loading" | "authenticated" | "anonymous">(
    () => (hasPersistedSession() ? "loading" : "anonymous"),
  );

  // Restore the session on first render: silent refresh through the httpOnly
  // cookie, then /me. Access tokens are memory-only, so a reload must go
  // through the cookie.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!hasPersistedSession()) {
        setStatus("anonymous");
        return;
      }
      try {
        const restored = await refreshSession();
        if (!restored) throw new Error("session expired");
        const res = await apiFetch<{ user: SessionUser }>("/me");
        if (!cancelled) {
          setUser(res.user);
          setStatus("authenticated");
        }
      } catch {
        if (!cancelled) {
          clearTokens();
          setUser(null);
          setStatus("anonymous");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Cross-tab logout: when another tab signs out, drop the local session.
  useEffect(() => {
    return onSignedOut(() => {
      clearTokens();
      setUser(null);
      setStatus("anonymous");
    });
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const payload = await apiFetch<AuthPayload>("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    });
    const sessionUser = await completeAuth(payload);
    setUser(sessionUser);
    setStatus("authenticated");
    return sessionUser;
  }, []);

  const register = useCallback(
    async (input: {
      name: string;
      email: string;
      password: string;
      bootstrapToken?: string;
    }) => {
      const payload = await apiFetch<AuthPayload>("/auth/register", {
        method: "POST",
        body: JSON.stringify({ name: input.name, email: input.email, password: input.password }),
        headers: input.bootstrapToken
          ? { "X-Bootstrap-Token": input.bootstrapToken }
          : undefined,
      });
      const sessionUser = await completeAuth(payload);
      setUser(sessionUser);
      setStatus("authenticated");
      return sessionUser;
    },
    [],
  );

  const acceptInvite = useCallback(
    async (input: { token: string; name: string; password: string }) => {
      const payload = await apiFetch<AuthPayload>("/auth/accept-invite", {
        method: "POST",
        body: JSON.stringify(input),
      });
      const sessionUser = await completeAuth(payload);
      setUser(sessionUser);
      setStatus("authenticated");
      return sessionUser;
    },
    [],
  );

  const logout = useCallback(async () => {
    try {
      const csrfToken = getCsrfToken();
      await fetch("/api/v1/auth/logout", {
        method: "POST",
        credentials: "include",
        headers: csrfToken ? { "X-CSRF-Token": csrfToken } : undefined,
      });
    } catch {
      /* network failure must not block local logout */
    }
    clearTokens(true); // also signs sibling tabs out
    setUser(null);
    setStatus("anonymous");
  }, []);

  const changePassword = useCallback(
    async (currentPassword: string, newPassword: string) => {
      await apiFetch<{ message: string }>("/auth/change-password", {
        method: "POST",
        body: JSON.stringify({ currentPassword, newPassword }),
      });
    },
    [],
  );

  const hasPermission = useCallback(
    (permission: Permission) => user?.permissions.includes(permission) ?? false,
    [user],
  );

  const value = useMemo(
    () => ({
      user,
      status,
      login,
      register,
      acceptInvite,
      logout,
      changePassword,
      hasPermission,
    }),
    [user, status, login, register, acceptInvite, logout, changePassword, hasPermission],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}

export type { ApiError };
