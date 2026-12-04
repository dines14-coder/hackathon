import { createPrivateKey, sign } from "node:crypto";
import { mapGitHubError } from "./common";
import { HttpClient } from "../types";

/**
 * GitHub App authentication (least-privilege installation access).
 * - A short-lived JWT signed with the App private key identifies the App.
 * - The JWT is exchanged for an installation access token (1 hour), which is
 *   cached and refreshed before expiry.
 */

export interface GitHubAppCredentials {
  appId: string;
  installationId: string;
  privateKeyPem: string;
}

function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

export function signAppJwt(
  appId: string,
  privateKeyPem: string,
  now: Date = new Date(),
): string {
  const nowSeconds = Math.floor(now.getTime() / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64url(
    JSON.stringify({
      iat: nowSeconds - 60,
      exp: nowSeconds + 9 * 60,
      iss: appId,
    }),
  );
  const unsigned = `${header}.${payload}`;
  const key = createPrivateKey(privateKeyPem);
  const signature = sign("RSA-SHA256", Buffer.from(unsigned), key).toString("base64url");
  return `${unsigned}.${signature}`;
}

/** Parses/validates App credential input; throws CONFIG_INVALID on bad keys. */
export function validateAppCredentials(
  appId: string,
  installationId: string,
  privateKeyPem: string,
): GitHubAppCredentials {
  if (!/^\d+$/.test(appId)) {
    throw new Error("GitHub App ID must be numeric");
  }
  if (!/^\d+$/.test(installationId)) {
    throw new Error("GitHub installation ID must be numeric");
  }
  if (!privateKeyPem.includes("PRIVATE KEY")) {
    throw new Error("privateKeyPem does not look like a PEM private key");
  }
  // Ensure the key material actually parses before any network call.
  createPrivateKey(privateKeyPem);
  return { appId, installationId, privateKeyPem };
}

export function createInstallationTokenProvider(
  http: HttpClient,
  creds: GitHubAppCredentials,
  baseUrl = "https://api.github.com",
): () => Promise<string> {
  let cached: { token: string; expiresAt: number } | null = null;
  return async (): Promise<string> => {
    if (cached && cached.expiresAt > Date.now() + 60_000) {
      return cached.token;
    }
    const jwt = signAppJwt(creds.appId, creds.privateKeyPem);
    const res = await http.request(
      `${baseUrl}/app/installations/${creds.installationId}/access_tokens`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${jwt}`,
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
        },
      },
    );
    if (res.status !== 201) {
      mapGitHubError(res.status, res.body, res.headers);
    }
    const body = res.body as { token: string; expires_at: string };
    cached = { token: body.token, expiresAt: new Date(body.expires_at).getTime() };
    return body.token;
  };
}
