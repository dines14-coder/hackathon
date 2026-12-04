import crypto from "node:crypto";

export interface EncryptedBlob {
  ciphertext: string;
  iv: string;
  authTag: string;
}

/**
 * AES-256-GCM encryption used by the secret store. The master key must be a
 * 64-hex-char (32 byte) value from SECRET_ENCRYPTION_KEY.
 */
export function encryptWithKey(
  plaintext: string,
  keyHex: string,
): EncryptedBlob {
  const key = Buffer.from(keyHex, "hex");
  if (key.length !== 32) {
    throw new Error("encryption key must be 32 bytes (64 hex characters)");
  }
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  return {
    ciphertext: ciphertext.toString("base64"),
    iv: iv.toString("base64"),
    authTag: cipher.getAuthTag().toString("base64"),
  };
}

export function decryptWithKey(blob: EncryptedBlob, keyHex: string): string {
  const key = Buffer.from(keyHex, "hex");
  if (key.length !== 32) {
    throw new Error("encryption key must be 32 bytes (64 hex characters)");
  }
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(blob.iv, "base64"),
  );
  decipher.setAuthTag(Buffer.from(blob.authTag, "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(blob.ciphertext, "base64")),
    decipher.final(),
  ]).toString("utf8");
}
