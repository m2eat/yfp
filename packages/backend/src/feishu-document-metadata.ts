import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Actor, DocumentReferenceView } from '@yfp/contracts';
import {
  decryptFeishuUserCredential,
  encryptFeishuUserCredential,
  feishuTokenEncryptionAvailable,
  feishuUserCredentials,
  type Runtime,
} from '@yfp/database';
import { DomainError } from './errors.js';
import { tenantTransaction, withTenantInvocation } from './tenant-transaction.js';

const feishuTokenEndpoint = 'https://accounts.feishu.cn/oauth/v3/token';
const metadataResponseSchema = z.object({
  code: z.number().int().optional(),
  data: z.object({
    document: z.object({ title: z.string().optional() }).optional(),
    node: z.object({ title: z.string().optional() }).optional(),
    spreadsheet: z.object({ title: z.string().optional() }).optional(),
    app: z.object({ name: z.string().optional() }).optional(),
  }).optional(),
}).passthrough();
const tokenResponseSchema = z.object({
  code: z.number().int().optional(),
  access_token: z.string().min(1).optional(),
  expires_in: z.number().int().positive().optional(),
  refresh_token: z.string().min(1).optional(),
  refresh_token_expires_in: z.number().int().positive().optional(),
}).passthrough();

export type FeishuDocumentKind = 'docx' | 'wiki' | 'sheet' | 'bitable';
export type DocumentReferenceStatus = DocumentReferenceView['status'];
export type FeishuDocumentReferenceResolution = {
  kind: FeishuDocumentKind;
  url: string;
  title: string | null;
  sourceAuthorized: boolean;
  status: DocumentReferenceStatus;
};
export type FeishuDocumentReferenceResolver = {
  resolveFeishuDocumentReference: (actor: Actor, url: string) => Promise<FeishuDocumentReferenceResolution>;
};

type ParsedFeishuDocument = {
  kind: FeishuDocumentKind;
  resourceId: string;
  canonicalUrl: string;
  apiOrigin: 'https://open.feishu.cn' | 'https://open.larksuite.com';
};
export type AccessTokenResult =
  | { accessToken: string; status: null }
  | { accessToken: null; status: Extract<DocumentReferenceStatus, 'reconnect_required' | 'unavailable'> };
type RefreshedToken =
  | { accessToken: string; accessTokenExpiresAt: string; refreshToken: string | null; refreshTokenExpiresAt: string | null; status: null }
  | { accessToken: null; accessTokenExpiresAt: null; refreshToken: null; refreshTokenExpiresAt: null; status: Extract<DocumentReferenceStatus, 'reconnect_required' | 'unavailable'> };
type CredentialPreparation =
  | { kind: 'token'; accessToken: string }
  | { kind: 'unavailable'; status: Extract<DocumentReferenceStatus, 'reconnect_required' | 'unavailable'> }
  | { kind: 'refresh'; refreshToken: string; refreshTokenEncrypted: string };


export class FeishuDocumentMetadataResolver implements FeishuDocumentReferenceResolver {
  constructor(
    private readonly runtime: Runtime,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  async resolveFeishuDocumentReference(actor: Actor, url: string): Promise<FeishuDocumentReferenceResolution> {
    const document = parseFeishuDocumentUrl(url);
    return withTenantInvocation(this.runtime, actor, 'feishu', 'feishu.document-metadata.resolve', async () => {
      const credential = await this.accessToken(actor);
      if (credential.accessToken === null) {
        return { kind: document.kind, url: document.canonicalUrl, title: null, sourceAuthorized: false, status: credential.status };
      }
      return this.readMetadata(document, credential.accessToken);
    });
  }

  /** The person's user token, refreshed and re-stored when expired; null with a reason when it cannot be used. */
  async accessToken(actor: Actor): Promise<AccessTokenResult> {
    if (!feishuTokenEncryptionAvailable()) return { accessToken: null, status: 'unavailable' };
    const prepared = await tenantTransaction(
      this.runtime,
      actor,
      'feishu',
      'feishu.document-metadata.credential',
      async tx => {
        const [credential] = await tx.select().from(feishuUserCredentials).where(and(
          eq(feishuUserCredentials.tenantId, actor.tenantId),
          eq(feishuUserCredentials.personId, actor.personId),
        )).for('update');
        if (!credential) return { kind: 'unavailable', status: 'reconnect_required' } satisfies CredentialPreparation;

        let accessToken: string;
        try {
          accessToken = decryptFeishuUserCredential(credential.accessTokenEncrypted);
        } catch {
          return { kind: 'unavailable', status: 'unavailable' } satisfies CredentialPreparation;
        }
        const accessExpiresAt = Date.parse(credential.accessTokenExpiresAt);
        if (Number.isFinite(accessExpiresAt) && accessExpiresAt > Date.now()) {
          return { kind: 'token', accessToken } satisfies CredentialPreparation;
        }
        const refreshExpiresAt = credential.refreshTokenExpiresAt ? Date.parse(credential.refreshTokenExpiresAt) : Number.NaN;
        if (!credential.refreshTokenEncrypted || !Number.isFinite(refreshExpiresAt) || refreshExpiresAt <= Date.now()) {
          return { kind: 'unavailable', status: 'reconnect_required' } satisfies CredentialPreparation;
        }
        try {
          return {
            kind: 'refresh',
            refreshToken: decryptFeishuUserCredential(credential.refreshTokenEncrypted),
            refreshTokenEncrypted: credential.refreshTokenEncrypted,
          } satisfies CredentialPreparation;
        } catch {
          return { kind: 'unavailable', status: 'unavailable' } satisfies CredentialPreparation;
        }
      },
    );
    if (prepared.kind === 'token') return { accessToken: prepared.accessToken, status: null };
    if (prepared.kind === 'unavailable') return { accessToken: null, status: prepared.status };

    const refreshed = await this.refreshAccessToken(prepared.refreshToken);
    if (refreshed.accessToken === null) return { accessToken: null, status: refreshed.status };
    return tenantTransaction<AccessTokenResult>(this.runtime, actor, 'feishu', 'feishu.document-metadata.refresh', async tx => {
      const [credential] = await tx.select().from(feishuUserCredentials).where(and(
        eq(feishuUserCredentials.tenantId, actor.tenantId),
        eq(feishuUserCredentials.personId, actor.personId),
      )).for('update');
      if (!credential) return { accessToken: null, status: 'reconnect_required' };

      let currentAccessToken: string;
      try {
        currentAccessToken = decryptFeishuUserCredential(credential.accessTokenEncrypted);
      } catch {
        return { accessToken: null, status: 'unavailable' };
      }
      const currentAccessExpiresAt = Date.parse(credential.accessTokenExpiresAt);
      if (Number.isFinite(currentAccessExpiresAt) && currentAccessExpiresAt > Date.now()) {
        return { accessToken: currentAccessToken, status: null };
      }
      if (credential.refreshTokenEncrypted !== prepared.refreshTokenEncrypted) {
        return { accessToken: null, status: 'reconnect_required' };
      }

      let encryptedAccessToken: string;
      let encryptedRefreshToken: string | null = null;
      try {
        encryptedAccessToken = encryptFeishuUserCredential(refreshed.accessToken);
        encryptedRefreshToken = refreshed.refreshToken ? encryptFeishuUserCredential(refreshed.refreshToken) : null;
      } catch {
        return { accessToken: null, status: 'unavailable' };
      }
      await tx.update(feishuUserCredentials).set({
        accessTokenEncrypted: encryptedAccessToken,
        accessTokenExpiresAt: refreshed.accessTokenExpiresAt,
        refreshTokenEncrypted: encryptedRefreshToken,
        refreshTokenExpiresAt: refreshed.refreshTokenExpiresAt,
        updatedAt: new Date().toISOString(),
      }).where(and(
        eq(feishuUserCredentials.tenantId, actor.tenantId),
        eq(feishuUserCredentials.personId, actor.personId),
        eq(feishuUserCredentials.refreshTokenEncrypted, prepared.refreshTokenEncrypted),
      ));
      return { accessToken: refreshed.accessToken, status: null };
    });
  }

  private async refreshAccessToken(refreshToken: string): Promise<RefreshedToken> {
    let response: Response;
    try {
      const body = new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: process.env.FEISHU_APP_ID?.trim() ?? '',
        client_secret: process.env.FEISHU_APP_SECRET?.trim() ?? '',
        refresh_token: refreshToken,
      });
      if (!body.get('client_id') || !body.get('client_secret')) {
        return { accessToken: null, accessTokenExpiresAt: null, refreshToken: null, refreshTokenExpiresAt: null, status: 'unavailable' };
      }
      response = await this.fetcher(feishuTokenEndpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      return { accessToken: null, accessTokenExpiresAt: null, refreshToken: null, refreshTokenExpiresAt: null, status: 'unavailable' };
    }

    const parsed = tokenResponseSchema.safeParse(await jsonBody(response));
    const payload = parsed.success ? parsed.data : null;
    if (!response.ok || payload?.code !== 0 || !payload.access_token || !payload.expires_in) {
      const needsReconnect = payload?.code === 20024 || payload?.code === 20026 || payload?.code === 20037 || payload?.code === 20064 || payload?.code === 20073;
      return {
        accessToken: null,
        accessTokenExpiresAt: null,
        refreshToken: null,
        refreshTokenExpiresAt: null,
        status: needsReconnect ? 'reconnect_required' : 'unavailable',
      };
    }
    const accessTokenExpiresAt = expiresAt(payload.expires_in);
    if (!accessTokenExpiresAt) {
      return { accessToken: null, accessTokenExpiresAt: null, refreshToken: null, refreshTokenExpiresAt: null, status: 'unavailable' };
    }
    // A successful refresh invalidates the submitted one-time token, so only a replacement may be persisted.
    return {
      accessToken: payload.access_token,
      accessTokenExpiresAt,
      refreshToken: payload.refresh_token ?? null,
      refreshTokenExpiresAt: payload.refresh_token && payload.refresh_token_expires_in ? expiresAt(payload.refresh_token_expires_in) : null,
      status: null,
    };
  }

  private async readMetadata(document: ParsedFeishuDocument, accessToken: string): Promise<FeishuDocumentReferenceResolution> {
    const endpoint = metadataEndpoint(document);
    let response: Response;
    try {
      response = await this.fetcher(endpoint, {
        headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      return { kind: document.kind, url: document.canonicalUrl, title: null, sourceAuthorized: false, status: 'unavailable' };
    }
    const parsed = metadataResponseSchema.safeParse(await jsonBody(response));
    const payload = parsed.success ? parsed.data : null;
    const tokenRequiresReauthorization = payload?.code === 20005 || payload?.code === 20006 || payload?.code === 99991679;
    if (response.status === 401 || tokenRequiresReauthorization) {
      return { kind: document.kind, url: document.canonicalUrl, title: null, sourceAuthorized: false, status: 'reconnect_required' };
    }
    if (response.status === 403 || permissionDenied(payload?.code)) {
      return { kind: document.kind, url: document.canonicalUrl, title: null, sourceAuthorized: false, status: 'restricted' };
    }
    if (response.status === 404 || resourceNotFound(document.kind, payload?.code)) {
      return { kind: document.kind, url: document.canonicalUrl, title: null, sourceAuthorized: false, status: 'not_found' };
    }
    if (!response.ok || payload?.code !== 0) {
      return { kind: document.kind, url: document.canonicalUrl, title: null, sourceAuthorized: false, status: 'unverified' };
    }
    const title = titleFromResponse(document.kind, payload);
    return {
      kind: document.kind,
      url: document.canonicalUrl,
      title,
      sourceAuthorized: true,
      status: title ? 'linked' : 'unverified',
    };
  }
}

export function parseFeishuDocumentUrl(value: string): ParsedFeishuDocument {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new DomainError(400, 'DOCUMENT_REFERENCE_UNSUPPORTED', '仅支持受信任的飞书文档链接');
  }
  const feishuHost = url.hostname === 'feishu.cn' || url.hostname.endsWith('.feishu.cn');
  const larkHost = url.hostname === 'larksuite.com' || url.hostname.endsWith('.larksuite.com');
  if (url.protocol !== 'https:' || (!feishuHost && !larkHost) || url.username || url.password || (url.port && url.port !== '443')) {
    throw new DomainError(400, 'DOCUMENT_REFERENCE_UNSUPPORTED', '仅支持受信任的飞书文档链接');
  }
  const [pathKind, resourceId] = url.pathname.split('/').filter(Boolean);
  const kind = pathKind === 'docx' ? 'docx'
    : pathKind === 'wiki' ? 'wiki'
      : pathKind === 'sheet' || pathKind === 'sheets' ? 'sheet'
        : pathKind === 'base' || pathKind === 'bitable' ? 'bitable'
          : null;
  if (!kind || !resourceId || !/^[A-Za-z0-9_-]{6,200}$/.test(resourceId)) {
    throw new DomainError(400, 'DOCUMENT_REFERENCE_UNSUPPORTED', '仅支持飞书文档、知识库、表格和多维表格链接');
  }
  url.pathname = `/${kind === 'sheet' ? 'sheets' : kind === 'bitable' ? 'base' : kind}/${resourceId}`;
  if (kind !== 'bitable') url.search = '';
  url.hash = '';
  return {
    kind,
    resourceId,
    canonicalUrl: url.toString(),
    apiOrigin: larkHost ? 'https://open.larksuite.com' : 'https://open.feishu.cn',
  };
}

function metadataEndpoint(document: ParsedFeishuDocument): string {
  const encodedId = encodeURIComponent(document.resourceId);
  if (document.kind === 'docx') return `${document.apiOrigin}/open-apis/docx/v1/documents/${encodedId}`;
  if (document.kind === 'wiki') return `${document.apiOrigin}/open-apis/wiki/v2/spaces/get_node?token=${encodedId}`;
  if (document.kind === 'sheet') return `${document.apiOrigin}/open-apis/sheets/v3/spreadsheets/${encodedId}`;
  return `${document.apiOrigin}/open-apis/bitable/v1/apps/${encodedId}`;
}

function titleFromResponse(kind: FeishuDocumentKind, payload: z.infer<typeof metadataResponseSchema> | null): string | null {
  const value = kind === 'docx' ? payload?.data?.document?.title
    : kind === 'wiki' ? payload?.data?.node?.title
      : kind === 'sheet' ? payload?.data?.spreadsheet?.title
        : payload?.data?.app?.name;
  const title = value?.trim();
  return title && title.length <= 1_000 ? title : null;
}

function permissionDenied(code: number | undefined): boolean {
  return code === 131006 || code === 1310213 || code === 1770032;
}

function resourceNotFound(kind: FeishuDocumentKind, code: number | undefined): boolean {
  if (kind === 'docx') return code === 1770002 || code === 1770003;
  if (kind === 'wiki') return code === 131005;
  if (kind === 'sheet') return code === 1310214 || code === 1310249;
  return code === 1254040;
}



function expiresAt(seconds: number): string | null {
  const value = Date.now() + seconds * 1_000;
  return Number.isSafeInteger(value) ? new Date(value).toISOString() : null;
}

async function jsonBody(response: Response): Promise<unknown | null> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}
