import { describe, expect, it } from 'vitest';
import { attachmentStoreEndpoint } from '../src/collaboration-attachments.js';

describe('attachment store endpoint', () => {
  it('accepts HTTPS anywhere and plain HTTP only on loopback or a deployment-internal service name', () => {
    expect(attachmentStoreEndpoint('S3_ENDPOINT', 'https://s3.example.com')).toBe('https://s3.example.com/');
    expect(attachmentStoreEndpoint('S3_ENDPOINT', 'http://rustfs:9000')).toBe('http://rustfs:9000/');
    expect(attachmentStoreEndpoint('S3_ENDPOINT', 'http://127.0.0.1:59400')).toBe('http://127.0.0.1:59400/');
    expect(attachmentStoreEndpoint('S3_ENDPOINT', 'http://[::1]:9000')).toBe('http://[::1]:9000/');
  });

  it('refuses plain HTTP to other hosts and any address carrying credentials', () => {
    for (const value of ['http://s3.example.com', 'http://10.0.0.5:9000', 'https://key:secret@s3.example.com', 'ftp://rustfs', 'not a url']) {
      expect(() => attachmentStoreEndpoint('S3_ENDPOINT', value)).toThrow(/S3_ENDPOINT/);
    }
  });
});
