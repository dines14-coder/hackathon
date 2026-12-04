import { FormEvent, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { MIN_PASSWORD_LENGTH } from "@premortem/shared";
import { useAuth } from "../lib/auth";
import { errorMessage } from "../lib/format";
import { Alert, Button, Input, Label } from "../components/ui";
import { AuthLayout } from "./Login";

export function AcceptInvite() {
  const [params] = useSearchParams();
  const { acceptInvite } = useAuth();
  const navigate = useNavigate();
  const [token, setToken] = useState(params.get("token") ?? "");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await acceptInvite({ token, name, password });
      navigate("/dashboard", { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout title="Accept your invitation">
      <form onSubmit={submit} className="space-y-4">
        {error && <Alert kind="error">{error}</Alert>}
        <div>
          <Label>Invitation token</Label>
          <Input
            required
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="Paste the token from your invitation link"
          />
        </div>
        <div>
          <Label>Full name</Label>
          <Input
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoComplete="name"
          />
        </div>
        <div>
          <Label>Password</Label>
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
          {busy ? "Joining…" : "Join organization"}
        </Button>
      </form>
    </AuthLayout>
  );
}
