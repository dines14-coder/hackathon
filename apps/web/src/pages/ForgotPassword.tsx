import { FormEvent, useState } from "react";
import { Link } from "react-router-dom";
import { apiFetch } from "../lib/api";
import { errorMessage } from "../lib/format";
import { Alert, Button, Input, Label } from "../components/ui";
import { AuthLayout } from "./Login";

interface ForgotResponse {
  message: string;
  devResetToken?: string;
  note?: string;
}

export function ForgotPassword() {
  const [email, setEmail] = useState("");
  const [response, setResponse] = useState<ForgotResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const body = await apiFetch<ForgotResponse>("/auth/forgot-password", {
        method: "POST",
        body: JSON.stringify({ email }),
      });
      setResponse(body);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout title="Reset your password">
      {response ? (
        <div className="space-y-4">
          <Alert kind="info">{response.message}</Alert>
          {response.devResetToken && (
            <Alert kind="info">
              <p className="font-medium">Development reset token</p>
              <p className="mt-1 break-all font-mono text-xs">
                {response.devResetToken}
              </p>
              <p className="mt-1 text-xs">{response.note}</p>
              <Link
                to={`/reset-password?token=${encodeURIComponent(response.devResetToken)}`}
                className="mt-2 inline-block font-medium text-sky-700 underline dark:text-sky-300"
              >
                Continue with this token
              </Link>
            </Alert>
          )}
          <Link
            to="/login"
            className="block text-sm text-indigo-600 hover:text-indigo-500 dark:text-indigo-400"
          >
            Back to sign in
          </Link>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          {error && <Alert kind="error">{error}</Alert>}
          <div>
            <Label>Email</Label>
            <Input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <Button type="submit" disabled={busy} className="w-full">
            {busy ? "Requesting…" : "Request reset link"}
          </Button>
          <Link
            to="/login"
            className="block text-sm text-indigo-600 hover:text-indigo-500 dark:text-indigo-400"
          >
            Back to sign in
          </Link>
        </form>
      )}
    </AuthLayout>
  );
}
