import { describe, expect, it } from "vitest";
import { decryptWithKey, encryptWithKey } from "../../security/crypto";
import { TEST_MASTER_KEY } from "../helpers/testConfig";

describe("AES-256-GCM primitives (security/crypto)", () => {
  it("round-trips plaintext", () => {
    const blob = encryptWithKey("api-key-123", TEST_MASTER_KEY);
    expect(decryptWithKey(blob, TEST_MASTER_KEY)).toBe("api-key-123");
  });

  it("uses a fresh random IV for every encryption", () => {
    const a = encryptWithKey("same-value", TEST_MASTER_KEY);
    const b = encryptWithKey("same-value", TEST_MASTER_KEY);
    expect(a.iv).not.toBe(b.iv);
    expect(a.ciphertext).not.toBe(b.ciphertext);
  });

  it("rejects tampered ciphertext", () => {
    const blob = encryptWithKey("sensitive", TEST_MASTER_KEY);
    const tampered = {
      ...blob,
      ciphertext: `${blob.ciphertext.slice(0, -4)}AAAA`,
    };
    expect(() => decryptWithKey(tampered, TEST_MASTER_KEY)).toThrow();
  });

  it("rejects a tampered auth tag", () => {
    const blob = encryptWithKey("sensitive", TEST_MASTER_KEY);
    const tampered = { ...blob, authTag: "A".repeat(blob.authTag.length) };
    expect(() => decryptWithKey(tampered, TEST_MASTER_KEY)).toThrow();
  });

  it("rejects decryption with the wrong key", () => {
    const blob = encryptWithKey("sensitive", TEST_MASTER_KEY);
    expect(() => decryptWithKey(blob, "0".repeat(64))).toThrow();
  });

  it("rejects keys that are not 32 bytes", () => {
    expect(() => encryptWithKey("x", "abcd")).toThrow(/32 bytes/);
  });
});
