import { FormEvent, useCallback, useEffect, useState } from "react";
import {
  ClassificationPolicyDTO,
  DataClassification,
  MIN_PASSWORD_LENGTH,
  PROVIDER_MODES,
  ProviderMode,
} from "@premortem/shared";
import { apiFetch } from "../lib/api";
import { useAuth } from "../lib/auth";
import { errorMessage } from "../lib/format";
import {
  Alert,
  Badge,
  Button,
  Card,
  Input,
  Label,
  PageHeader,
  Select,
  Spinner,
} from "../components/ui";

const PROVIDER_MODE_LABELS: Record<ProviderMode, string> = {
  PRIVATE: "Private (self-hosted models only)",
  ENTERPRISE_CLOUD: "Enterprise cloud (dedicated tenant)",
  HYBRID: "Hybrid (private preferred, cloud fallback)",
  NONE: "None (no AI provider may process this data)",
};

const CLASSIFICATION_LABELS: Record<DataClassification, string> = {
  PUBLIC: "Public",
  INTERNAL: "Internal",
  CONFIDENTIAL: "Confidential",
  RESTRICTED: "Restricted",
};

type RuleInput = Pick<
  ClassificationPolicyDTO,
  "level" | "defaultProviderMode" | "allowedProviderModes" | "allowRawTransfer"
>;

export function Settings() {
  return (
    <div>
      <PageHeader
        title="Settings"
        description="Tenant-wide data classification policy and account security."
      />
      <div className="space-y-8">
        <ClassificationPolicy />
        <ChangePassword />
      </div>
    </div>
  );
}

function ClassificationPolicy() {
  const { hasPermission } = useAuth();
  const canWrite = hasPermission("settings:write");

  const [rules, setRules] = useState<RuleInput[] | null>(null);
  const [labels, setLabels] = useState<Partial<Record<DataClassification, string>>>({});
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const body = await apiFetch<{ rules: ClassificationPolicyDTO[] }>("/settings/classifications");
      setRules(
        body.rules.map(({ level, defaultProviderMode, allowedProviderModes, allowRawTransfer }) => ({
          level,
          defaultProviderMode,
          allowedProviderModes,
          allowRawTransfer,
        })),
      );
      setLabels(
        Object.fromEntries(body.rules.map((r) => [r.level, r.label])) as Partial<
          Record<DataClassification, string>
        >,
      );
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (!rules) {
    if (error) return <Alert kind="error">{error}</Alert>;
    return <Spinner />;
  }

  const setRule = (level: DataClassification, patch: Partial<RuleInput>) => {
    setRules((current) =>
      (current ?? []).map((r) => (r.level === level ? { ...r, ...patch } : r)),
    );
  };

  const invalid =
    rules.some((r) => !r.allowedProviderModes.includes(r.defaultProviderMode)) ||
    rules.some((r) => r.allowedProviderModes.length === 0);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSuccess(null);
    setBusy(true);
    try {
      await apiFetch("/settings/classifications", {
        method: "PUT",
        body: JSON.stringify({ rules }),
      });
      setSuccess("Policy saved. It applies to all AI analysis from now on.");
      void load();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section>
      <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
        Data classification policy
      </h2>
      <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
        Controls how AI providers may process data at each classification level. Enforced by the
        API; shown here for transparency and configuration.
      </p>

      <form onSubmit={save} className="mt-4 space-y-4">
        {error && <Alert kind="error">{error}</Alert>}
        {success && <Alert kind="success">{success}</Alert>}

        {rules.map((rule) => (
          <Card key={rule.level} className="p-5">
            <div className="mb-3 flex items-center gap-2">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {CLASSIFICATION_LABELS[rule.level]}
              </h3>
              <Badge
                tone={
                  rule.level === "RESTRICTED" || rule.level === "CONFIDENTIAL"
                    ? "danger"
                    : "neutral"
                }
              >
                {rule.level}
              </Badge>
              {labels[rule.level] && (
                <span className="text-xs text-slate-400 dark:text-slate-500">
                  {labels[rule.level]}
                </span>
              )}
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <Label>Default provider mode</Label>
                <Select
                  disabled={!canWrite}
                  value={rule.defaultProviderMode}
                  onChange={(e) =>
                    setRule(rule.level, {
                      defaultProviderMode: e.target.value as ProviderMode,
                    })
                  }
                >
                  {rule.allowedProviderModes.map((mode) => (
                    <option key={mode} value={mode}>
                      {PROVIDER_MODE_LABELS[mode]}
                    </option>
                  ))}
                  {!rule.allowedProviderModes.includes(rule.defaultProviderMode) && (
                    <option value={rule.defaultProviderMode} disabled>
                      {PROVIDER_MODE_LABELS[rule.defaultProviderMode]} (disallowed)
                    </option>
                  )}
                </Select>
              </div>
              <div>
                <Label>Allowed provider modes</Label>
                <div className="mt-2 space-y-1.5">
                  {PROVIDER_MODES.map((mode) => (
                    <label
                      key={mode}
                      className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300"
                    >
                      <input
                        type="checkbox"
                        disabled={!canWrite}
                        checked={rule.allowedProviderModes.includes(mode)}
                        onChange={(e) =>
                          setRule(rule.level, {
                            allowedProviderModes: e.target.checked
                              ? [...rule.allowedProviderModes, mode]
                              : rule.allowedProviderModes.filter((m) => m !== mode),
                          })
                        }
                      />
                      {PROVIDER_MODE_LABELS[mode]}
                    </label>
                  ))}
                </div>
              </div>
            </div>
            <label className="mt-3 flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                disabled={!canWrite}
                checked={rule.allowRawTransfer}
                onChange={(e) => setRule(rule.level, { allowRawTransfer: e.target.checked })}
              />
              Allow raw data transfer outside the private environment
            </label>
          </Card>
        ))}

        {canWrite && (
          <div className="flex items-center gap-3">
            <Button type="submit" disabled={busy || invalid}>
              {busy ? "Saving…" : "Save policy"}
            </Button>
            {invalid && (
              <span className="text-sm text-amber-600 dark:text-amber-400">
                Default provider mode must be one of the allowed modes.
              </span>
            )}
          </div>
        )}
        {!canWrite && (
          <p className="text-sm text-slate-400 dark:text-slate-500">
            You need the <code>settings:write</code> permission to change this policy.
          </p>
        )}
      </form>
    </section>
  );
}

function ChangePassword() {
  const { changePassword } = useAuth();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSuccess(null);
    if (newPassword !== confirm) {
      setError("New passwords do not match.");
      return;
    }
    setBusy(true);
    try {
      await changePassword(currentPassword, newPassword);
      setCurrentPassword("");
      setNewPassword("");
      setConfirm("");
      setSuccess(
        "Password changed. All other sessions were signed out; this one remains active.",
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section>
      <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
        Account security
      </h2>
      <Card className="mt-4 p-5">
        <form onSubmit={submit} className="grid max-w-xl gap-4">
          {error && <Alert kind="error">{error}</Alert>}
          {success && <Alert kind="success">{success}</Alert>}
          <div>
            <Label>Current password</Label>
            <Input
              type="password"
              required
              autoComplete="current-password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
            />
          </div>
          <div>
            <Label>New password</Label>
            <Input
              type="password"
              required
              minLength={MIN_PASSWORD_LENGTH}
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
            />
            <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">
              At least {MIN_PASSWORD_LENGTH} characters with lowercase, uppercase and a digit.
            </p>
          </div>
          <div>
            <Label>Confirm new password</Label>
            <Input
              type="password"
              required
              autoComplete="new-password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
            />
          </div>
          <div>
            <Button type="submit" disabled={busy}>
              {busy ? "Changing…" : "Change password"}
            </Button>
          </div>
        </form>
      </Card>
    </section>
  );
}
