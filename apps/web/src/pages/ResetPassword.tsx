import { FormEvent, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { MIN_PASSWORD_LENGTH } from "@premortem/shared";
import { apiFetch } from "../lib/api";
import { errorMessage } from "../lib/format";
import { Alert, Button, Input, Label } from "../components/ui";
import { AuthLayout } from "./Login";

export function ResetPassword() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [token, setToken] = useState(params.get("token") ?? "");
  const [password, setPassword] = useState("");
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await apiFetch("/auth/reset-password", {
        method: "POST",
        body: JSON.stringify({ token, password }),
      });
      setDone(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <AuthLayout title="Password reset">
        <Alert kind="success">
          Your password has been reset. All previous sessions were signed out.
        </Alert>
        <Button className="mt-4 w-full" onClick={() => navigate("/login")}>
          Sign in with your new password
        </Button>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout title="Choose a new password">
      <form onSubmit={submit} className="space-y-4">
        {error && <Alert kind="error">{error}</Alert>}
        <div>
          <Label>Reset token</Label>
          <Input
            required
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="Paste the token from your reset link"
          />
        </div>
        <div>
          <Label>New password</Label>
          <Input
            type="password"
            required
            minLength={MIN_PASSWORD_LENGTH}
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">
            At least {MIN_PASSWORD_LENGTH} characters with lowercase, uppercase
            and a digit.
          </p>
        </div>
        <Button type="submit" disabled={busy} className="w-full">
          {busy ? "Resetting…" : "Reset password"}
        </Button>
        <Link
          to="/login"
          className="block text-sm text-indigo-600 hover:text-indigo-500 dark:text-indigo-400"
        >
          Back to sign in
        </Link>
      </form>
    </AuthLayout>
  );
}
