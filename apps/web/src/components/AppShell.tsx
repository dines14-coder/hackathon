import { ReactNode } from "react";
import { NavLink, Outlet, useNavigate } from "react-router-dom";
import { Permission, ROLE_LABELS, Role } from "@premortem/shared";
import { useAuth } from "../lib/auth";
import { useTheme } from "../lib/theme";
import { SocketStatus } from "./SocketStatus";
import { UNAVAILABLE_FEATURES } from "../pages/UnavailablePage";

interface NavItem {
  label: string;
  to: string;
  permission?: Permission;
  available: boolean;
}

const NAV: NavItem[] = [
  { label: "Dashboard", to: "/dashboard", permission: "project:read", available: true },
  { label: "Projects", to: "/projects", permission: "project:read", available: true },
  { label: "Environments", to: "/environments", permission: "environment:read", available: true },
  { label: "Integrations", to: "/integrations", permission: "integration:read", available: true },
  { label: "Pipelines", to: "/pipelines", permission: "pipeline:read", available: true },
  { label: "Security", to: "/security", permission: "security:read", available: true },
  { label: "Monitoring", to: "/monitoring", permission: "monitoring:read", available: true },
  { label: "Logs", to: "/logs", permission: "monitoring:read", available: true },
  { label: "Incidents", to: "/incidents", permission: "monitoring:read", available: true },
  { label: "Alerts", to: "/alerts", permission: "alert:read", available: true },
  { label: "Dependencies", to: "/dependencies", permission: "monitoring:read", available: true },
  { label: "Users", to: "/users", permission: "user:read", available: true },
  { label: "Audit Log", to: "/audit", permission: "audit:read", available: true },
  { label: "Settings", to: "/settings", permission: "settings:read", available: true },
];

export function AppShell({ children }: { children?: ReactNode }) {
  return (
    <div className="flex min-h-screen">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar />
        <main className="flex-1 px-6 py-6">{children ?? <Outlet />}</main>
      </div>
    </div>
  );
}

function Sidebar() {
  const { hasPermission } = useAuth();
  const visible = NAV.filter((item) => !item.permission || hasPermission(item.permission));
  const unavailable = UNAVAILABLE_FEATURES;

  return (
    <aside className="flex w-60 shrink-0 flex-col border-r border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
      <div className="flex h-14 items-center gap-2 border-b border-slate-200 px-4 dark:border-slate-800">
        <span className="flex h-7 w-7 items-center justify-center rounded bg-indigo-600 text-sm font-bold text-white">
          PM
        </span>
        <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          Pre-Mortem AI
        </span>
      </div>
      <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-4">
        <p className="px-2 pb-1 text-xs font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500">
          Foundation
        </p>
        {visible.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            className={({ isActive }) =>
              `block rounded-md px-2 py-2 text-sm font-medium ${
                isActive
                  ? "bg-indigo-50 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300"
                  : "text-slate-600 hover:bg-slate-50 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-100"
              }`
            }
          >
            {item.label}
          </NavLink>
        ))}
        <p className="px-2 pb-1 pt-4 text-xs font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500">
          Planned (later phases)
        </p>
        {unavailable.map((feature) => (
          <NavLink
            key={feature.path}
            to={feature.path}
            className="block rounded-md px-2 py-2 text-sm text-slate-400 hover:bg-slate-50 dark:text-slate-500 dark:hover:bg-slate-800"
          >
            {feature.title}
            <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400">
              Phase {feature.phase}
            </span>
          </NavLink>
        ))}
      </nav>
    </aside>
  );
}

function Topbar() {
  const { user, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();

  return (
    <header className="flex h-14 items-center justify-between border-b border-slate-200 bg-white px-6 dark:border-slate-800 dark:bg-slate-900">
      <div className="flex items-center gap-3 text-sm">
        <span className="font-medium text-slate-700 dark:text-slate-300">
          {user?.tenantName}
        </span>
        {user && (
          <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-xs font-medium text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300">
            {ROLE_LABELS[user.role as Role]}
          </span>
        )}
      </div>
      <div className="flex items-center gap-3">
        <SocketStatus />
        <button
          type="button"
          onClick={toggleTheme}
          className="rounded-md px-2 py-1.5 text-sm text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
          aria-label="Toggle theme"
        >
          {theme === "dark" ? "Light" : "Dark"}
        </button>
        <div className="flex items-center gap-2">
          <span className="text-sm text-slate-600 dark:text-slate-300">{user?.email}</span>
          <button
            type="button"
            onClick={() => {
              void logout().then(() => navigate("/login"));
            }}
            className="rounded-md px-2 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            Sign out
          </button>
        </div>
      </div>
    </header>
  );
}
