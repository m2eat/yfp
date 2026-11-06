import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const algorithm = 'aes-256-gcm';
const version = 'v1';

export function encryptAssistantModelApiKey(value: string): string {
  const key = assistantModelEncryptionKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv(algorithm, key, iv);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return [version, iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), encrypted.toString('base64url')].join(':');
}

export function decryptAssistantModelApiKey(value: string): string {
  const [storedVersion, ivEncoded, tagEncoded, encryptedEncoded, ...extra] = value.split(':');
  if (storedVersion !== version || !ivEncoded || !tagEncoded || !encryptedEncoded || extra.length > 0) {
    throw new Error('Stored assistant model credential has an unsupported format');
  }
  const decipher = createDecipheriv(algorithm, assistantModelEncryptionKey(), Buffer.from(ivEncoded, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagEncoded, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(encryptedEncoded, 'base64url')), decipher.final()]).toString('utf8');
}

export function assistantModelEncryptionKey(): Buffer {
  const encoded = process.env.ASSISTANT_MODEL_ENCRYPTION_KEY?.trim();
  if (!encoded || !/^[A-Za-z0-9_-]+$/.test(encoded)) {
    throw new Error('ASSISTANT_MODEL_ENCRYPTION_KEY must be a base64url-encoded 32-byte key');
  }
  const key = Buffer.from(encoded, 'base64url');
  if (key.length !== 32) throw new Error('ASSISTANT_MODEL_ENCRYPTION_KEY must be a base64url-encoded 32-byte key');
  return key;
}
