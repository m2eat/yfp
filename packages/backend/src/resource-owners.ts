import { resourceRefSchema, sameResource, type Actor, type AttachmentPreviewKind, type ResourceRef } from '@yfp/contracts';
import type { ModuleTransaction } from './tenant-transaction.js';
import { DomainError } from './errors.js';

export type ResourceView = {
  resource: ResourceRef; version: number; label: string; href: string | null;
  /** Set for attachments the browser can show in place. */
  previewable?: AttachmentPreviewKind | null;
};
export type ThreadResourceAccess = { resource: ResourceRef; version: number; canManage: boolean };
export type ThreadResourceOwner = {
  authorize(actor: Actor, resource: ResourceRef, write: boolean, tx?: ModuleTransaction): Promise<ThreadResourceAccess>;
  recipients(actor: Actor, resource: ResourceRef, personIds: readonly string[], tx: ModuleTransaction): Promise<Array<{ id: string; name: string }>>;
  changed?(actor: Actor, resource: ResourceRef, eventKey: string): Promise<void>;
  /** People who watch the resource and may read it, to be told of new comments; none when the owner has no watching. */
  watchers?(actor: Actor, resource: ResourceRef, tx: ModuleTransaction): Promise<string[]>;
  /** People who took part in the discussion: those mentioned in it and the comment's author, who then follow the resource. */
  participated?(actor: Actor, resource: ResourceRef, people: { mentioned: readonly string[]; author: string }, tx: ModuleTransaction): Promise<void>;
  /** Those of `personIds` who silenced the resource on Feishu; none when the owner has no such silencing. */
  feishuMuted?(tenantId: string, resource: ResourceRef, personIds: readonly string[], tx: ModuleTransaction): Promise<string[]>;
};
export type ResourceReader = {
  type: string;
  contractVersion: number;
  read(actor: Actor, resource: ResourceRef, tx?: ModuleTransaction): Promise<ResourceView>;
  thread?: ThreadResourceOwner;
};
export type ResourceContribution = { owner: string; readers: readonly ResourceReader[] };

export class ResourceOwnerRegistry {
  private readonly readers = new Map<string, ResourceReader>();
  private sealed = false;

  register(contribution: ResourceContribution): void {
    if (this.sealed) throw new Error('Resource owner registry is sealed');
    for (const reader of contribution.readers) {
      const ref = resourceRefSchema.parse({ owner: contribution.owner, type: reader.type, contractVersion: reader.contractVersion, id: 'registration' });
      const key = this.key(ref);
      if (this.readers.has(key) || typeof reader.read !== 'function') throw new Error(`Invalid or duplicate resource reader: ${key}`);
      this.readers.set(key, reader);
    }
  }

  seal(): void { this.sealed = true; }

  async read(actor: Actor, rawResource: ResourceRef, tx?: ModuleTransaction): Promise<ResourceView> {
    const resource = resourceRefSchema.parse(rawResource);
    const view = await this.reader(resource).read(actor, resource, tx);
    if (!sameResource(resource, view.resource) || !Number.isInteger(view.version) || view.version < 1
      || typeof view.label !== 'string' || !safeResourceHref(view.href)) {
      throw denied();
    }
    return view;
  }

  async thread(actor: Actor, rawResource: ResourceRef, write: boolean, tx?: ModuleTransaction): Promise<ThreadResourceAccess> {
    const resource = resourceRefSchema.parse(rawResource);
    const access = await this.threadOwner(resource).authorize(actor, resource, write, tx);
    if (!sameResource(resource, access.resource) || !Number.isInteger(access.version) || access.version < 1 || typeof access.canManage !== 'boolean') throw denied();
    return access;
  }

  recipients(actor: Actor, resource: ResourceRef, personIds: readonly string[], tx: ModuleTransaction): Promise<Array<{ id: string; name: string }>> {
    return this.threadOwner(resourceRefSchema.parse(resource)).recipients(actor, resource, personIds, tx);
  }

  async watchers(actor: Actor, resource: ResourceRef, tx: ModuleTransaction): Promise<string[]> {
    return await this.threadOwner(resourceRefSchema.parse(resource)).watchers?.(actor, resource, tx) ?? [];
  }

  async participated(actor: Actor, resource: ResourceRef, people: { mentioned: readonly string[]; author: string }, tx: ModuleTransaction): Promise<void> {
    await this.threadOwner(resourceRefSchema.parse(resource)).participated?.(actor, resource, people, tx);
  }

  async feishuMuted(tenantId: string, resource: ResourceRef, personIds: readonly string[], tx: ModuleTransaction): Promise<string[]> {
    return await this.threadOwner(resourceRefSchema.parse(resource)).feishuMuted?.(tenantId, resource, personIds, tx) ?? [];
  }

  async changed(actor: Actor, resource: ResourceRef, eventKey: string): Promise<void> {
    await this.threadOwner(resourceRefSchema.parse(resource)).changed?.(actor, resource, eventKey);
  }

  private reader(resource: ResourceRef): ResourceReader {
    if (!this.sealed) throw new Error('Resource owner registry is not sealed');
    const reader = this.readers.get(this.key(resource));
    if (!reader) throw denied();
    return reader;
  }

  private threadOwner(resource: ResourceRef): ThreadResourceOwner {
    const owner = this.reader(resource).thread;
    if (!owner) throw denied();
    return owner;
  }

  private key(resource: ResourceRef): string { return `${resource.owner}:${resource.type}:${resource.contractVersion}`; }
}

function denied(): DomainError {
  return new DomainError(403, 'RESOURCE_OWNER_UNAVAILABLE', '资源类型、版本或读取资格不可用');
}

function safeResourceHref(href: string | null): boolean {
  if (href === null) return true;
  if (typeof href !== 'string') return false;
  for (let index = 0; index < href.length; index += 1) {
    const code = href.charCodeAt(index);
    if (code <= 32 || code === 92) return false;
  }
  if (href.startsWith('/') && !href.startsWith('//')) return true;
  try {
    const url = new URL(href);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch {
    return false;
  }
}
