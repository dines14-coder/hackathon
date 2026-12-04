import { Db } from "../repos";
import { decryptWithKey, encryptWithKey } from "./crypto";

/**
 * Secret-store interface (spec §3.13): integration credentials are never
 * written in plaintext. Values are AES-256-GCM encrypted with the master key
 * and persisted through the pluggable SecretRepo. A Vault/KMS backend can
 * replace this implementation later without touching callers.
 */
export interface SecretStore {
  set(tenantId: string, scope: string, key: string, value: string): Promise<void>;
  get(tenantId: string, scope: string, key: string): Promise<string | null>;
  delete(tenantId: string, scope: string, key: string): Promise<void>;
  /** Lists metadata only — never secret values. */
  list(tenantId: string, scope: string): Promise<
    { key: string; version: number; createdAt: Date }[]
  >;
}

export class EncryptedSecretStore implements SecretStore {
  constructor(
    private readonly db: Db,
    private readonly masterKeyHex: string,
  ) {}

  async set(
    tenantId: string,
    scope: string,
    key: string,
    value: string,
  ): Promise<void> {
    const blob = encryptWithKey(value, this.masterKeyHex);
    const existing = await this.db.secrets.findOne(tenantId, scope, key);
    await this.db.secrets.upsert(tenantId, scope, key, {
      ciphertext: blob.ciphertext,
      iv: blob.iv,
      authTag: blob.authTag,
      version: (existing?.version ?? 0) + 1,
    });
  }

  async get(
    tenantId: string,
    scope: string,
    key: string,
  ): Promise<string | null> {
    const record = await this.db.secrets.findOne(tenantId, scope, key);
    if (!record) return null;
    try {
      return decryptWithKey(
        {
          ciphertext: record.ciphertext,
          iv: record.iv,
          authTag: record.authTag,
        },
        this.masterKeyHex,
      );
    } catch {
      // Tampered or key-mismatched ciphertext must not crash callers.
      return null;
    }
  }

  async delete(tenantId: string, scope: string, key: string): Promise<void> {
    await this.db.secrets.remove(tenantId, scope, key);
  }

  async list(
    tenantId: string,
    scope: string,
  ): Promise<{ key: string; version: number; createdAt: Date }[]> {
    const records = await this.db.secrets.list(tenantId, scope);
    return records.map((r) => ({
      key: r.key,
      version: r.version,
      createdAt: r.createdAt,
    }));
  }
}
