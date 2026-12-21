import { createHash } from 'node:crypto';
import { Socket, connect } from 'node:net';
import { PassThrough, Readable, type Writable } from 'node:stream';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { AttachmentPolicy, AttachmentPreviewKind, ThreadAttachmentState, ThreadAttachmentView } from '@yfp/contracts';
import { DomainError } from './errors.js';

const MEBIBYTE = 1024 * 1024;
const defaultAttachmentBytes = 25 * MEBIBYTE;
const defaultAttachmentCount = 10;
const defaultTotalAttachmentBytes = 100 * MEBIBYTE;
const defaultUploadExpiryHours = 24;
/** Scripts, source and config files are plain text: they pass only the text check and are always downloaded, never run or previewed. */
const textExtensions = [
  '.log', '.txt', '.csv', '.tsv', '.json', '.md',
  '.sh', '.bash', '.zsh', '.ps1', '.bat', '.cmd',
  '.py', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.go', '.rs', '.java', '.kt', '.rb', '.php', '.lua', '.c', '.h', '.cpp', '.cs', '.swift',
  '.sql', '.yaml', '.yml', '.toml', '.ini', '.conf', '.env', '.properties', '.xml', '.diff', '.patch',
];
const allowedExtensions = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.pdf', '.docx', '.xlsx', '.pptx', '.zip', ...textExtensions];

type AttachmentRecord = {
  id: string;
  originalName: string;
  detectedMimeType: string | null;
  byteSize: number;
  state: ThreadAttachmentState;
  failureReason: string | null;
  createdAt: string;
};

export type PrivateAttachmentStorage = {
  put: (key: string, body: Readable, contentType: string, contentLength: number) => Promise<void>;
  get: (key: string) => Promise<{ body: Readable; contentType: string | undefined }>;
  remove: (key: string) => Promise<void>;
};

export type AttachmentScanner = {
  write: (chunk: Buffer) => Promise<void>;
  finish: () => Promise<void>;
  abort: () => void;
};

export type AttachmentScannerFactory = {
  open: () => Promise<AttachmentScanner>;
};

export type UploadedAttachment = {
  byteSize: number;
  sha256: string;
  detectedMimeType: string;
};

export function attachmentPolicy(): AttachmentPolicy {
  const configured = (name: string, fallback: number, maximum: number) => {
    const raw = process.env[name];
    if (raw === undefined || raw.trim() === '') return fallback;
    if (!/^\d+$/.test(raw)) throw new DomainError(503, 'ATTACHMENT_POLICY_INVALID', `${name} 必须是正整数`);
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
      throw new DomainError(503, 'ATTACHMENT_POLICY_INVALID', `${name} 超出安全范围`);
    }
    return value;
  };
  const maxAttachmentBytes = configured('COLLABORATION_MAX_ATTACHMENT_BYTES', defaultAttachmentBytes, 500 * MEBIBYTE);
  const maxAttachmentsPerComment = configured('COLLABORATION_MAX_ATTACHMENTS_PER_COMMENT', defaultAttachmentCount, 30);
  const maxTotalAttachmentBytes = configured('COLLABORATION_MAX_TOTAL_ATTACHMENT_BYTES', defaultTotalAttachmentBytes, 1024 * MEBIBYTE);
  const uploadExpiresAfterHours = configured('COLLABORATION_UPLOAD_TTL_HOURS', defaultUploadExpiryHours, 168);
  if (maxTotalAttachmentBytes < maxAttachmentBytes) {
    throw new DomainError(503, 'ATTACHMENT_POLICY_INVALID', '附件总大小限制不能小于单文件限制');
  }
  return { maxAttachmentBytes, maxAttachmentsPerComment, maxTotalAttachmentBytes, uploadExpiresAfterHours, allowedExtensions };
}

export function attachmentView(record: AttachmentRecord): ThreadAttachmentView {
  return {
    id: record.id,
    name: record.originalName,
    mimeType: record.detectedMimeType,
    size: record.byteSize,
    state: record.state,
    failureReason: record.failureReason,
    previewable: attachmentPreviewKind(record.detectedMimeType),
    createdAt: record.createdAt,
  };
}

const officePreviewKinds: Record<string, AttachmentPreviewKind> = {
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
};

/** Only the type the server detected counts; a file claiming a type it was not found to have is not shown. */
export function attachmentPreviewKind(mimeType: string | null): AttachmentPreviewKind | null {
  if (!mimeType) return null;
  if (mimeType.startsWith('image/')) return 'image';
  if (mimeType === 'application/pdf') return 'pdf';
  return officePreviewKinds[mimeType] ?? null;
}

export function safeAttachmentName(value: string): string {
  const sanitized = value.replace(/[\\/\u0000-\u001f\u007f]/g, '_').trim();
  if (!sanitized || sanitized === '.' || sanitized === '..') {
    throw new DomainError(400, 'ATTACHMENT_NAME_INVALID', '附件名称无效');
  }
  return sanitized.slice(0, 255);
}

function extensionOf(name: string): string {
  const index = name.lastIndexOf('.');
  return index < 0 ? '' : name.slice(index).toLowerCase();
}

export function requireAllowedAttachmentName(name: string): string {
  const sanitized = safeAttachmentName(name);
  if (!allowedExtensions.includes(extensionOf(sanitized))) {
    throw new DomainError(400, 'ATTACHMENT_TYPE_REJECTED', '仅支持图片、PDF、Office 文档、压缩包、日志和脚本等文本附件');
  }
  return sanitized;
}

export function detectAttachmentMime(signature: Buffer, name: string): string | null {
  const extension = extensionOf(name);
  const starts = (bytes: number[]) => signature.subarray(0, bytes.length).equals(Buffer.from(bytes));
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return extension === '.png' ? 'image/png' : null;
  if (starts([0xff, 0xd8, 0xff])) return ['.jpg', '.jpeg'].includes(extension) ? 'image/jpeg' : null;
  if (signature.subarray(0, 6).toString('ascii') === 'GIF87a' || signature.subarray(0, 6).toString('ascii') === 'GIF89a') return extension === '.gif' ? 'image/gif' : null;
  if (signature.subarray(0, 4).toString('ascii') === 'RIFF' && signature.subarray(8, 12).toString('ascii') === 'WEBP') return extension === '.webp' ? 'image/webp' : null;
  if (signature.subarray(0, 5).toString('ascii') === '%PDF-') return extension === '.pdf' ? 'application/pdf' : null;
  if (starts([0x50, 0x4b, 0x03, 0x04]) || starts([0x50, 0x4b, 0x05, 0x06]) || starts([0x50, 0x4b, 0x07, 0x08])) {
    const officeTypes: Record<string, string> = {
      '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      '.zip': 'application/zip',
    };
    return officeTypes[extension] ?? null;
  }
  if (textExtensions.includes(extension) && isSafeText(signature)) return 'text/plain';
  return null;
}

function isSafeText(sample: Buffer): boolean {
  if (sample.length === 0) return true;
  const trimmed = sample.subarray(0, 512).toString('utf8').trimStart().toLowerCase();
  if (trimmed.startsWith('<!doctype html') || trimmed.startsWith('<html') || trimmed.startsWith('<svg')) return false;
  let controls = 0;
  for (const byte of sample) {
    if (byte === 0) return false;
    if (byte < 9 || (byte > 13 && byte < 32)) controls += 1;
  }
  return controls * 100 <= sample.length;
}

function writeChunk(stream: Writable, chunk: Buffer): Promise<void> {
  if (stream.destroyed) return Promise.reject(new DomainError(502, 'ATTACHMENT_STORAGE_UNAVAILABLE', '私有附件存储连接已中断'));
  if (stream.write(chunk)) return Promise.resolve();
  const settled = Promise.withResolvers<void>();
  const cleanup = () => {
    stream.off('drain', onDrain);
    stream.off('error', onError);
  };
  const onDrain = () => {
    cleanup();
    settled.resolve();
  };
  const onError = (error: Error) => {
    cleanup();
    settled.reject(error);
  };
  stream.once('drain', onDrain);
  stream.once('error', onError);
  return settled.promise;
}

export async function streamPrivateAttachment(
  source: AsyncIterable<Buffer | Uint8Array>,
  expectedBytes: number,
  name: string,
  objectKey: string,
  storage: PrivateAttachmentStorage,
  scannerFactory: AttachmentScannerFactory,
): Promise<UploadedAttachment> {
  const scanner = await scannerFactory.open();
  const body = new PassThrough();
  body.on('error', () => undefined);
  const upload = storage.put(objectKey, body, 'application/octet-stream', expectedBytes).catch(error => {
    body.destroy(error instanceof Error ? error : undefined);
    throw error;
  });
  void upload.catch(() => undefined);
  const signature: Buffer[] = [];
  let signatureLength = 0;
  let bytes = 0;
  const hash = createHash('sha256');
  try {
    for await (const value of source) {
      const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
      bytes += chunk.length;
      if (bytes > expectedBytes) throw new DomainError(400, 'ATTACHMENT_SIZE_MISMATCH', '上传附件超过声明大小');
      hash.update(chunk);
      if (signatureLength < 4_096) {
        const part = chunk.subarray(0, 4_096 - signatureLength);
        signature.push(part);
        signatureLength += part.length;
      }
      await Promise.all([writeChunk(body, chunk), scanner.write(chunk)]);
    }
    if (bytes !== expectedBytes) throw new DomainError(400, 'ATTACHMENT_SIZE_MISMATCH', '上传附件大小与声明不一致');
    const detectedMimeType = detectAttachmentMime(Buffer.concat(signature), name);
    if (!detectedMimeType) throw new DomainError(415, 'ATTACHMENT_TYPE_REJECTED', '附件实际类型不在允许范围内');
    body.end();
    await Promise.all([upload, scanner.finish()]);
    return { byteSize: bytes, sha256: hash.digest('hex'), detectedMimeType };
  } catch (error) {
    body.destroy(error instanceof Error ? error : undefined);
    scanner.abort();
    await Promise.allSettled([upload]);
    await storage.remove(objectKey).catch(() => undefined);
    throw error;
  }
}

class S3PrivateAttachmentStorage implements PrivateAttachmentStorage {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor() {
    const endpoint = requiredUrl('S3_ENDPOINT');
    const region = requiredValue('S3_REGION');
    const bucket = requiredValue('S3_BUCKET');
    const accessKeyId = requiredValue('S3_ACCESS_KEY_ID');
    const secretAccessKey = requiredValue('S3_SECRET_ACCESS_KEY');
    const forcePathStyle = requiredBoolean('S3_FORCE_PATH_STYLE');
    this.client = new S3Client({ endpoint, region, forcePathStyle, credentials: { accessKeyId, secretAccessKey } });
    this.bucket = bucket;
  }

  async put(key: string, body: Readable, contentType: string, contentLength: number): Promise<void> {
    await this.client.send(new PutObjectCommand({
      Bucket: this.bucket,
      Key: key,
      Body: body,
      ContentType: contentType,
      ContentLength: contentLength,
    }));
  }

  async get(key: string): Promise<{ body: Readable; contentType: string | undefined }> {
    const result = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    if (!result.Body || !(result.Body instanceof Readable)) {
      throw new DomainError(502, 'ATTACHMENT_STORAGE_UNAVAILABLE', '私有附件存储返回了无效内容');
    }
    return { body: result.Body, contentType: result.ContentType };
  }

  async remove(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
}

class ClamAvScannerFactory implements AttachmentScannerFactory {
  async open(): Promise<AttachmentScanner> {
    const host = requiredValue('CLAMAV_HOST');
    const port = requiredPort('CLAMAV_PORT');
    const timeout = requiredTimeout('CLAMAV_TIMEOUT_MS');
    const socket = await openSocket(host, port, timeout);
    await writeSocket(socket, Buffer.from('zINSTREAM\0'));
    return new ClamAvScanner(socket, timeout);
  }
}

class ClamAvScanner implements AttachmentScanner {
  private completed = false;
  private response = '';
  private failure: Error | null = null;
  private readonly responseGate = Promise.withResolvers<string>();

  constructor(private readonly socket: Socket, timeout: number) {
    void this.responseGate.promise.catch(error => {
      this.failure = error instanceof Error ? error : new DomainError(503, 'ATTACHMENT_SCANNER_UNAVAILABLE', '附件安全扫描不可用');
    });
    socket.setTimeout(timeout, () => this.responseGate.reject(new DomainError(503, 'ATTACHMENT_SCANNER_UNAVAILABLE', '附件安全扫描超时')));
    socket.on('data', value => {
      this.response += value.toString('utf8');
      if (this.response.includes('FOUND')) this.failure = new DomainError(422, 'ATTACHMENT_REJECTED', '附件未通过安全扫描');
      if (this.response.includes('ERROR')) this.failure = new DomainError(503, 'ATTACHMENT_SCANNER_UNAVAILABLE', '附件安全扫描失败');
      if (this.response.includes('\n') || this.response.includes('OK') || this.response.includes('FOUND') || this.response.includes('ERROR')) this.responseGate.resolve(this.response);
    });
    socket.once('error', () => this.responseGate.reject(new DomainError(503, 'ATTACHMENT_SCANNER_UNAVAILABLE', '附件安全扫描不可用')));
    socket.once('close', () => {
      if (!this.completed && this.response.length === 0) this.responseGate.reject(new DomainError(503, 'ATTACHMENT_SCANNER_UNAVAILABLE', '附件安全扫描连接被关闭'));
    });
  }

  async write(chunk: Buffer): Promise<void> {
    if (this.failure) throw this.failure;
    if (this.completed) throw new DomainError(503, 'ATTACHMENT_SCANNER_UNAVAILABLE', '附件安全扫描会话已结束');
    const length = Buffer.allocUnsafe(4);
    length.writeUInt32BE(chunk.length);
    await writeSocket(this.socket, Buffer.concat([length, chunk]));
  }

  async finish(): Promise<void> {
    if (this.failure) throw this.failure;
    if (this.completed) return;
    this.completed = true;
    await writeSocket(this.socket, Buffer.alloc(4));
    const response = await this.responseGate.promise;
    this.socket.end();
    if (!/(?:^|:)\s*OK\b/.test(response)) {
      throw new DomainError(422, 'ATTACHMENT_REJECTED', '附件未通过安全扫描');
    }
  }

  abort(): void {
    this.completed = true;
    this.socket.destroy();
  }
}

export function defaultAttachmentStorage(): PrivateAttachmentStorage {
  return new S3PrivateAttachmentStorage();
}

export function defaultAttachmentScannerFactory(): AttachmentScannerFactory {
  return new ClamAvScannerFactory();
}

export function attachmentStorageConfigured(): boolean {
  try {
    defaultAttachmentStorage();
    return true;
  } catch {
    return false;
  }
}

export function attachmentScannerConfigured(): boolean {
  try {
    requiredValue('CLAMAV_HOST');
    requiredPort('CLAMAV_PORT');
    requiredTimeout('CLAMAV_TIMEOUT_MS');
    return true;
  } catch {
    return false;
  }
}

function requiredValue(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new DomainError(503, 'ATTACHMENT_STORAGE_NOT_CONFIGURED', `${name} 尚未配置`);
  return value;
}

function requiredUrl(name: string): string {
  return attachmentStoreEndpoint(name, requiredValue(name));
}

/**
 * The object store's address: HTTPS, or plain HTTP only where traffic never leaves the host or the deployment's own
 * network — loopback, or a single-label name such as the Compose service `rustfs`. Never with credentials in it.
 */
export function attachmentStoreEndpoint(name: string, value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new DomainError(503, 'ATTACHMENT_STORAGE_NOT_CONFIGURED', `${name} 必须是有效 URL`);
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  const internal = ['localhost', '127.0.0.1', '::1'].includes(host) || /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(host);
  if ((parsed.protocol !== 'https:' && !(internal && parsed.protocol === 'http:')) || parsed.username || parsed.password) {
    throw new DomainError(503, 'ATTACHMENT_STORAGE_NOT_CONFIGURED', `${name} 必须是无凭据的 HTTPS 地址，或部署内部服务（如 http://rustfs:9000）的地址`);
  }
  return parsed.toString();
}

function requiredBoolean(name: string): boolean {
  const value = requiredValue(name).toLowerCase();
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new DomainError(503, 'ATTACHMENT_STORAGE_NOT_CONFIGURED', `${name} 必须是 true 或 false`);
}

function requiredPort(name: string): number {
  const value = Number(requiredValue(name));
  if (!Number.isSafeInteger(value) || value < 1 || value > 65_535) throw new DomainError(503, 'ATTACHMENT_SCANNER_NOT_CONFIGURED', `${name} 无效`);
  return value;
}

function requiredTimeout(name: string): number {
  const value = Number(requiredValue(name));
  if (!Number.isSafeInteger(value) || value < 1_000 || value > 120_000) throw new DomainError(503, 'ATTACHMENT_SCANNER_NOT_CONFIGURED', `${name} 必须在 1000 到 120000 之间`);
  return value;
}

function openSocket(host: string, port: number, timeout: number): Promise<Socket> {
  const connected = Promise.withResolvers<Socket>();
  const socket = connect({ host, port });
  socket.setTimeout(timeout, () => {
    socket.destroy();
    connected.reject(new DomainError(503, 'ATTACHMENT_SCANNER_UNAVAILABLE', '附件安全扫描超时'));
  });
  socket.once('connect', () => connected.resolve(socket));
  socket.once('error', () => connected.reject(new DomainError(503, 'ATTACHMENT_SCANNER_UNAVAILABLE', '附件安全扫描不可用')));
  return connected.promise;
}

function writeSocket(socket: Socket, value: Buffer): Promise<void> {
  if (socket.destroyed) return Promise.reject(new DomainError(503, 'ATTACHMENT_SCANNER_UNAVAILABLE', '附件安全扫描连接已关闭'));
  if (socket.write(value)) return Promise.resolve();
  const settled = Promise.withResolvers<void>();
  const cleanup = () => {
    socket.off('drain', onDrain);
    socket.off('error', onError);
  };
  const onDrain = () => {
    cleanup();
    settled.resolve();
  };
  const onError = () => {
    cleanup();
    settled.reject(new DomainError(503, 'ATTACHMENT_SCANNER_UNAVAILABLE', '附件安全扫描连接中断'));
  };
  socket.once('drain', onDrain);
  socket.once('error', onError);
  return settled.promise;
}
