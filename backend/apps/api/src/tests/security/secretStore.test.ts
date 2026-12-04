import { beforeEach, describe, expect, it } from "vitest";
import { EncryptedSecretStore } from "../../security/secretStore";
import { Db } from "../../repos";
import { createFakeDb } from "../helpers/fakeDb";
import { TEST_MASTER_KEY } from "../helpers/testConfig";

describe("EncryptedSecretStore (security/secretStore)", () => {
  let db: Db;
  let store: EncryptedSecretStore;
  const tenant = "tenant-1";

  beforeEach(() => {
    db = createFakeDb();
    store = new EncryptedSecretStore(db, TEST_MASTER_KEY);
  });

  it("round-trips values and never persists plaintext", async () => {
    await store.set(tenant, "github", "token", "ghp_supersecret");
    expect(await store.get(tenant, "github", "token")).toBe("ghp_supersecret");

    const records = await db.secrets.list(tenant, "github");
    expect(records).toHaveLength(1);
    expect(records[0].ciphertext).not.toContain("ghp_supersecret");
    expect(JSON.stringify(records)).not.toContain("ghp_supersecret");
  });

  it("returns null for missing keys", async () => {
    expect(await store.get(tenant, "github", "nope")).toBeNull();
  });

  it("bumps the version on re-set", async () => {
    await store.set(tenant, "github", "token", "v1");
    await store.set(tenant, "github", "token", "v2");
    const records = await db.secrets.list(tenant, "github");
    expect(records).toHaveLength(1);
    expect(records[0].version).toBe(2);
    expect(await store.get(tenant, "github", "token")).toBe("v2");
  });

  it("deletes values", async () => {
    await store.set(tenant, "github", "token", "x");
    await store.delete(tenant, "github", "token");
    expect(await store.get(tenant, "github", "token")).toBeNull();
  });

  it("returns null when stored ciphertext is tampered", async () => {
    await store.set(tenant, "github", "token", "x");
    const [record] = await db.secrets.list(tenant, "github");
    await db.secrets.upsert(tenant, "github", "token", {
      ciphertext: `${record.ciphertext.slice(0, -4)}AAAA`,
      iv: record.iv,
      authTag: record.authTag,
      version: record.version + 1,
    });
    expect(await store.get(tenant, "github", "token")).toBeNull();
  });

  it("lists metadata only (no key material)", async () => {
    await store.set(tenant, "github", "token", "x");
    await store.set(tenant, "github", "client-secret", "y");
    const meta = await store.list(tenant, "github");
    expect(meta).toHaveLength(2);
    for (const item of meta) {
      expect(item).toHaveProperty("key");
      expect(item).toHaveProperty("version");
      expect(item).toHaveProperty("createdAt");
      expect(item).not.toHaveProperty("ciphertext");
      expect(item).not.toHaveProperty("authTag");
    }
  });
});
