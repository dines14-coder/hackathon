import { FormEvent, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { MIN_PASSWORD_LENGTH } from "@premortem/shared";
import { useAuth } from "../lib/auth";
import { errorMessage } from "../lib/format";
import { Alert, Button, Input, Label } from "../components/ui";
import { AuthLayout } from "./Login";

/**
 * Self-registration is only accepted for the very first account of a fresh
 * install (the API returns 403 otherwise). The server surfaces that message.
 */
export function Register() {
  const { register } = useAuth();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [bootstrapToken, setBootstrapToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await register({
        name,
        email,
        password,
        bootstrapToken: bootstrapToken.trim() || undefined,
      });
      navigate("/dashboard", { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout title="Initial platform setup">
      <p className="mb-4 text-sm text-slate-500 dark:text-slate-400">
        Registration is open only for the first account, which becomes the
        Super Admin. Afterwards, users join via invitation.
      </p>
      <form onSubmit={submit} className="space-y-4">
        {error && <Alert kind="error">{error}</Alert>}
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
          <Label>Email</Label>
          <Input
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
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
        <div>
          <Label>Bootstrap token (optional)</Label>
          <Input
            type="password"
            autoComplete="off"
            value={bootstrapToken}
            onChange={(e) => setBootstrapToken(e.target.value)}
            placeholder="Required when self-registration is disabled"
          />
        </div>
        <Button type="submit" disabled={busy} className="w-full">
          {busy ? "Creating…" : "Create account"}
        </Button>
      </form>
      <div className="mt-4 text-sm">
        <Link
          to="/login"
          className="text-indigo-600 hover:text-indigo-500 dark:text-indigo-400"
        >
          Back to sign in
        </Link>
      </div>
    </AuthLayout>
  );
}
