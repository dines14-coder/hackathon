import { FormEvent, useCallback, useEffect, useState } from "react";
import {
  ASSIGNABLE_ROLES,
  ListResponse,
  ROLE_LABELS,
  Role,
  UserDTO,
  USER_STATUSES,
} from "@premortem/shared";
import { apiFetch } from "../lib/api";
import { useAuth } from "../lib/auth";
import { errorMessage, formatDate, shortDate } from "../lib/format";
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  Label,
  PageHeader,
  Select,
  Spinner,
  Table,
  Td,
  Th,
} from "../components/ui";

const PAGE_SIZE = 15;

const STATUS_TONES: Record<UserDTO["status"], "success" | "info" | "danger" | "warning"> = {
  ACTIVE: "success",
  INVITED: "info",
  LOCKED: "warning",
  SUSPENDED: "danger",
};

interface InviteResponse {
  invite: {
    id: string;
    email: string;
    role: Role;
    status: "PENDING" | "ACCEPTED" | "EXPIRED";
    invitedByName: string;
    createdAt: string;
    expiresAt: string;
  };
  inviteToken: string;
}

export function Users() {
  const { hasPermission, user: currentUser } = useAuth();
  const canManage = hasPermission("user:manage");

  const [data, setData] = useState<ListResponse<UserDTO> | null>(null);
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [invited, setInvited] = useState<InviteResponse | null>(null);

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
      if (q) params.set("q", q);
      const result = await apiFetch<ListResponse<UserDTO>>(`/users?${params}`);
      setData(result);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [q, page]);

  useEffect(() => {
    void load();
  }, [load]);

  const changeRole = async (userId: string, role: Role) => {
    try {
      await apiFetch(`/users/${userId}/role`, {
        method: "PATCH",
        body: JSON.stringify({ role }),
      });
      void load();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const changeStatus = async (userId: string, status: "ACTIVE" | "SUSPENDED") => {
    try {
      await apiFetch(`/users/${userId}/status`, {
        method: "PATCH",
        body: JSON.stringify({ status }),
      });
      void load();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const totalPages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  return (
    <div>
      <PageHeader
        title="Users"
        description="Organization members and their roles."
      />

      {error && <Alert kind="error">{error}</Alert>}

      {canManage && (
        <InviteForm
          onInvited={(response) => {
            setInvited(response);
            void load();
          }}
        />
      )}

      {invited && canManage && (
        <Alert kind="info">
          <p className="font-medium">Invitation created for {invited.invite.email}</p>
          <p className="mt-1 text-xs">
            In Phase 1 there is no email connector yet. Share this one-time link with the user:
          </p>
          <p className="mt-1 break-all font-mono text-xs">
            {window.location.origin}/accept-invite?token={encodeURIComponent(invited.inviteToken)}
          </p>
        </Alert>
      )}

      <div className="mb-4">
        <Input
          className="max-w-xs"
          placeholder="Search name or email…"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
        />
      </div>

      <Card>
        {!data ? (
          <Spinner />
        ) : data.items.length === 0 ? (
          <EmptyState title="No users found" />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Name</Th>
                <Th>Email</Th>
                <Th>Status</Th>
                <Th>Role</Th>
                <Th>Last sign-in</Th>
                <Th>Created</Th>
                {canManage && <Th />}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {data.items.map((member) => (
                <tr key={member.id}>
                  <Td className="font-medium text-slate-900 dark:text-slate-100">{member.name}</Td>
                  <Td>{member.email}</Td>
                  <Td>
                    <Badge tone={STATUS_TONES[member.status]}>{member.status}</Badge>
                  </Td>
                  <Td>
                    {canManage && member.id !== currentUser?.id ? (
                      <Select
                        className="max-w-56"
                        value={member.role}
                        onChange={(e) => void changeRole(member.id, e.target.value as Role)}
                      >
                        {ASSIGNABLE_ROLES.map((r) => (
                          <option key={r} value={r}>
                            {ROLE_LABELS[r]}
                          </option>
                        ))}
                      </Select>
                    ) : (
                      ROLE_LABELS[member.role]
                    )}
                  </Td>
                  <Td className="whitespace-nowrap">
                    {member.lastLoginAt ? formatDate(member.lastLoginAt) : "—"}
                  </Td>
                  <Td className="whitespace-nowrap">{shortDate(member.createdAt)}</Td>
                  {canManage && (
                    <Td className="text-right">
                      {member.id !== currentUser?.id &&
                        (member.status === "SUSPENDED" ? (
                          <Button variant="ghost" onClick={() => void changeStatus(member.id, "ACTIVE")}>
                            Activate
                          </Button>
                        ) : (
                          <Button
                            variant="ghost"
                            onClick={() => void changeStatus(member.id, "SUSPENDED")}
                          >
                            Suspend
                          </Button>
                        ))}
                    </Td>
                  )}
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>

      {data && data.total > PAGE_SIZE && (
        <div className="mt-4 flex items-center justify-between text-sm text-slate-500 dark:text-slate-400">
          <span>
            Page {data.page} of {totalPages} · {data.total} total
          </span>
          <div className="flex gap-2">
            <Button variant="secondary" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
              Previous
            </Button>
            <Button
              variant="secondary"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function InviteForm({ onInvited }: { onInvited: (response: InviteResponse) => void }) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("DEVELOPER");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const response = await apiFetch<InviteResponse>("/users/invite", {
        method: "POST",
        body: JSON.stringify({ email, role }),
      });
      setEmail("");
      onInvited(response);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="mb-6 p-5">
      <h2 className="mb-3 text-sm font-semibold text-slate-900 dark:text-slate-100">
        Invite a team member
      </h2>
      <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
        {error && (
          <div className="w-full">
            <Alert kind="error">{error}</Alert>
          </div>
        )}
        <div className="min-w-56 flex-1">
          <Label>Email</Label>
          <Input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="teammate@company.com"
          />
        </div>
        <div className="w-56">
          <Label>Role</Label>
          <Select value={role} onChange={(e) => setRole(e.target.value as Role)}>
            {ASSIGNABLE_ROLES.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABELS[r]}
              </option>
            ))}
          </Select>
        </div>
        <Button type="submit" disabled={busy}>
          {busy ? "Sending…" : "Send invitation"}
        </Button>
      </form>
      <p className="mt-2 text-xs text-slate-400 dark:text-slate-500">
        Statuses: {USER_STATUSES.join(" · ")}
      </p>
    </Card>
  );
}
