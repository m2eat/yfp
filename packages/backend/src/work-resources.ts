import type { Actor, ManagementEventScanScheduler, ResourceRef } from '@yfp/contracts';
import { issues, memberships, people, roleGrants, type Runtime } from '@yfp/database';
import { and, eq, inArray } from 'drizzle-orm';
import { DomainError } from './errors.js';
import type { ModuleTransaction } from './tenant-transaction.js';
import type { ResourceContribution, ResourceView, ThreadResourceAccess } from './resource-owners.js';
import { workProjectGrantPredicate } from './work-memberships.js';
import type { WorkService } from './work.js';

const WORK_ISSUE_RESOURCE = { owner: 'work', type: 'issue', contractVersion: 1 } as const;
const WORK_PROJECT_RESOURCE = { owner: 'work', type: 'project', contractVersion: 1 } as const;

type Executor = Runtime['db'] | ModuleTransaction;
type IssueRecord = typeof issues.$inferSelect;

export function workIssueResource(id: string): ResourceRef {
  return { ...WORK_ISSUE_RESOURCE, id };
}

export class WorkResourceOwnerAdapter {
  constructor(
    private readonly runtime: Runtime,
    private readonly work: WorkService,
    private readonly managementScanScheduler?: ManagementEventScanScheduler,
  ) {}


  async read(actor: Actor, resource: ResourceRef, tx?: ModuleTransaction): Promise<ResourceView> {
    const issue = await this.issue(actor, resource, tx);
    await this.work.requireProject(actor, issue.projectId, false, tx);
    return {
      resource,
      version: issue.rowVersion,
      label: issue.title,
      href: `/tasks/${encodeURIComponent(issue.id)}`,
    };
  }

  async authorize(actor: Actor, resource: ResourceRef, write: boolean, tx?: ModuleTransaction): Promise<ThreadResourceAccess> {
    const issue = await this.issue(actor, resource, tx);
    const authorization = write
      ? await this.work.requireWritableProject(actor, issue.projectId, false, tx)
      : await this.work.requireProject(actor, issue.projectId, false, tx);
    return {
      resource,
      version: issue.rowVersion,
      canManage: authorization.membership.role === 'manager',
    };
  }

  async recipients(
    actor: Actor,
    resource: ResourceRef,
    personIds: readonly string[],
    tx: ModuleTransaction,
  ): Promise<Array<{ id: string; name: string }>> {
    const issue = await this.issue(actor, resource, tx);
    await this.work.requireProject(actor, issue.projectId, false, tx);
    const requested = [...new Set(personIds)];
    if (requested.length === 0) return [];
    const rows = await tx.select({ id: people.id, name: people.name })
      .from(people)
      .innerJoin(memberships, and(
        eq(memberships.tenantId, people.tenantId),
        eq(memberships.personId, people.id),
        eq(memberships.projectId, issue.projectId),
      ))
      .innerJoin(roleGrants, and(
        eq(roleGrants.tenantId, people.tenantId),
        eq(roleGrants.personId, people.id),
        workProjectGrantPredicate(actor.tenantId, issue.projectId, people.id, true),
      ))
      .where(and(
        eq(people.tenantId, actor.tenantId),
        eq(people.active, true),
        inArray(people.id, requested),
      ));
    const recipients = new Map(rows.map(person => [person.id, person]));
    return requested.flatMap(personId => {
      const recipient = recipients.get(personId);
      return recipient ? [recipient] : [];
    });
  }

  /** The issue's watchers who may still read it. */
  async watchers(actor: Actor, resource: ResourceRef, tx: ModuleTransaction): Promise<string[]> {
    const issue = await this.issue(actor, resource, tx);
    const watchers = await this.work.issueWatcherIds(tx, issue);
    return (await this.recipients(actor, resource, watchers, tx)).map(person => person.id);
  }

  /** Those of `personIds` who silenced the issue on Feishu. */
  feishuMuted(tenantId: string, resource: ResourceRef, personIds: readonly string[], tx: ModuleTransaction): Promise<string[]> {
    return this.work.feishuMutedAmong(tx, tenantId, resource.id, personIds);
  }

  /** The people mentioned in the discussion, and its author, watch the issue unless they chose otherwise. */
  async participated(actor: Actor, resource: ResourceRef, people: { mentioned: readonly string[]; author: string }, tx: ModuleTransaction): Promise<void> {
    const issue = await this.issue(actor, resource, tx);
    await this.work.watchBecause(tx, actor.tenantId, issue.id, people.mentioned.filter(id => id !== people.author), 'mentioned');
    await this.work.watchBecause(tx, actor.tenantId, issue.id, [people.author], 'commented');
  }

  async changed(actor: Actor, resource: ResourceRef, eventKey: string): Promise<void> {
    if (!this.managementScanScheduler) return;
    const issue = await this.issue(actor, resource);
    await this.work.requireProject(actor, issue.projectId);
    await this.managementScanScheduler.requestEventScan({
      tenantId: actor.tenantId,
      projectId: issue.projectId,
      eventKey,
      sourceOwner: 'collaboration',
    });
  }

  /**
   * A project as the holder of images pasted into a work item being created, before the item exists; creating it
   * moves them onto the item. It has no discussion of its own, so nobody is mentioned or notified through it.
   */
  async readProject(actor: Actor, resource: ResourceRef, tx?: ModuleTransaction): Promise<ResourceView> {
    const authorization = await this.work.requireProject(actor, this.projectId(resource), false, tx);
    return { resource, version: 1, label: authorization.project.name, href: null };
  }

  async authorizeProject(actor: Actor, resource: ResourceRef, write: boolean, tx?: ModuleTransaction): Promise<ThreadResourceAccess> {
    const projectId = this.projectId(resource);
    const authorization = write
      ? await this.work.requireWritableProject(actor, projectId, false, tx)
      : await this.work.requireProject(actor, projectId, false, tx);
    return { resource, version: 1, canManage: authorization.membership.role === 'manager' };
  }

  private projectId(resource: ResourceRef): string {
    if (resource.owner !== WORK_PROJECT_RESOURCE.owner || resource.type !== WORK_PROJECT_RESOURCE.type || resource.contractVersion !== WORK_PROJECT_RESOURCE.contractVersion) {
      throw new DomainError(403, 'RESOURCE_OWNER_UNAVAILABLE', '资源类型、版本或读取资格不可用');
    }
    return resource.id;
  }

  private async issue(actor: Actor, resource: ResourceRef, tx?: ModuleTransaction): Promise<IssueRecord> {
    if (
      resource.owner !== WORK_ISSUE_RESOURCE.owner
      || resource.type !== WORK_ISSUE_RESOURCE.type
      || resource.contractVersion !== WORK_ISSUE_RESOURCE.contractVersion
    ) {
      throw new DomainError(403, 'RESOURCE_OWNER_UNAVAILABLE', '资源类型、版本或读取资格不可用');
    }
    const db: Executor = tx ?? this.runtime.db;
    const query = db.select().from(issues).where(and(
      eq(issues.tenantId, actor.tenantId),
      eq(issues.id, resource.id),
    ));
    const [issue] = tx ? await query.for('update') : await query;
    if (!issue) throw new DomainError(404, 'ISSUE_NOT_FOUND', '工作项不存在');
    return issue;
  }
}

export function createWorkResourceContribution(adapter: WorkResourceOwnerAdapter): ResourceContribution {
  return {
    owner: 'work',
    readers: [{
      type: 'issue',
      contractVersion: 1,
      read: (actor, resource, tx) => adapter.read(actor, resource, tx),
      thread: {
        authorize: (actor, resource, write, tx) => adapter.authorize(actor, resource, write, tx),
        recipients: (actor, resource, personIds, tx) => adapter.recipients(actor, resource, personIds, tx),
        changed: (actor, resource, eventKey) => adapter.changed(actor, resource, eventKey),
        watchers: (actor, resource, tx) => adapter.watchers(actor, resource, tx),
        participated: (actor, resource, people, tx) => adapter.participated(actor, resource, people, tx),
        feishuMuted: (tenantId, resource, personIds, tx) => adapter.feishuMuted(tenantId, resource, personIds, tx),
      },
    }, {
      type: 'project',
      contractVersion: 1,
      read: (actor, resource, tx) => adapter.readProject(actor, resource, tx),
      thread: {
        authorize: (actor, resource, write, tx) => adapter.authorizeProject(actor, resource, write, tx),
        recipients: async () => [],
      },
    }],
  };
}
