import { createCipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';

export function encryptedFeishuCallback(payload: Record<string, unknown>, encryptKey: string): { body: Buffer; headers: Record<string, string> } {
  const iv = randomBytes(16);
  const cipher = createCipheriv('aes-256-cbc', createHash('sha256').update(encryptKey).digest(), iv);
  const encrypted = Buffer.concat([iv, cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]).toString('base64');
  const body = Buffer.from(JSON.stringify({ encrypt: encrypted }));
  const timestamp = Math.floor(Date.now() / 1_000).toString();
  const nonce = randomUUID();
  const signature = createHash('sha256').update(timestamp).update(nonce).update(encryptKey).update(body).digest('hex');
  return {
    body,
    headers: {
      'x-lark-request-nonce': nonce,
      'x-lark-request-timestamp': timestamp,
      'x-lark-signature': signature,
    },
  };
}
