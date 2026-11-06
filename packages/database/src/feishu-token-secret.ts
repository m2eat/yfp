import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const algorithm = 'aes-256-gcm';
const version = 'v1';
const additionalData = Buffer.from('yfp:feishu-user-credential:v1', 'utf8');

export function encryptFeishuUserCredential(value: string): string {
  const key = feishuTokenEncryptionKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv(algorithm, key, iv);
  cipher.setAAD(additionalData);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return [version, iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), encrypted.toString('base64url')].join(':');
}

export function decryptFeishuUserCredential(value: string): string {
  const [storedVersion, ivEncoded, tagEncoded, encryptedEncoded, ...extra] = value.split(':');
  if (storedVersion !== version || !ivEncoded || !tagEncoded || !encryptedEncoded || extra.length > 0) {
    throw new Error('Stored Feishu user credential has an unsupported format');
  }
  const decipher = createDecipheriv(algorithm, feishuTokenEncryptionKey(), Buffer.from(ivEncoded, 'base64url'));
  decipher.setAAD(additionalData);
  decipher.setAuthTag(Buffer.from(tagEncoded, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(encryptedEncoded, 'base64url')), decipher.final()]).toString('utf8');
}

export function feishuTokenEncryptionAvailable(): boolean {
  try {
    feishuTokenEncryptionKey();
    return true;
  } catch {
    return false;
  }
}

export function feishuTokenEncryptionKey(): Buffer {
  const encoded = process.env.FEISHU_TOKEN_ENCRYPTION_KEY?.trim();
  if (!encoded || !/^[A-Za-z0-9_-]+$/.test(encoded)) {
    throw new Error('FEISHU_TOKEN_ENCRYPTION_KEY must be a base64url-encoded 32-byte key');
  }
  const key = Buffer.from(encoded, 'base64url');
  if (key.length !== 32) throw new Error('FEISHU_TOKEN_ENCRYPTION_KEY must be a base64url-encoded 32-byte key');
  return key;
}
