import { randomBytes, createCipheriv, createDecipheriv } from "node:crypto";

// Encryption-at-rest for values the app must play back later (an Enable
// Banking session id, a catalog-account password) — unlike auth.ts's
// one-way password hashing, these have to be reversible. AES-256-GCM via
// node:crypto, same "no new dependency" style as the rest of lib/workspace.
const ALGO = "aes-256-gcm";
const NONCE_LENGTH = 12;
const TAG_LENGTH = 16;

function secretsKey(): Buffer {
  const raw = process.env.WORKSPACE_SECRETS_KEY;
  if (!raw) throw new Error("WORKSPACE_SECRETS_KEY is not configured");
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) throw new Error("WORKSPACE_SECRETS_KEY must decode to 32 bytes");
  return key;
}

export interface EncryptedSecret {
  // Ciphertext with the 16-byte GCM auth tag appended, so each secret only
  // needs two stored columns (ciphertext, nonce) rather than three.
  ciphertext: Buffer;
  nonce: Buffer;
}

export function encryptSecret(plaintext: string): EncryptedSecret {
  const nonce = randomBytes(NONCE_LENGTH);
  const cipher = createCipheriv(ALGO, secretsKey(), nonce);
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return { ciphertext: Buffer.concat([body, cipher.getAuthTag()]), nonce };
}

export function decryptSecret(ciphertext: Buffer, nonce: Buffer): string {
  if (ciphertext.length < TAG_LENGTH) throw new Error("Malformed encrypted secret");
  const tag = ciphertext.subarray(ciphertext.length - TAG_LENGTH);
  const body = ciphertext.subarray(0, ciphertext.length - TAG_LENGTH);
  const decipher = createDecipheriv(ALGO, secretsKey(), nonce);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
}
