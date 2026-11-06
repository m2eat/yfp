import { idSchema, type Actor } from '@yfp/contracts';
import { people, type Runtime } from '@yfp/database';
import { and, eq } from 'drizzle-orm';
import { DomainError } from './errors.js';
import { moduleReadDatabase } from './tenant-transaction.js';
import type { ResourceContribution } from './resource-owners.js';

export function createIdentityResourceContribution(runtime: Runtime): ResourceContribution {
  return {
    owner: 'identity',
    readers: [{
      type: 'person', contractVersion: 1,
      async read(actor: Actor, resource, tx) {
        const personId = idSchema.parse(resource.id);
        const db = tx ?? moduleReadDatabase(runtime);
        const [reader] = await db.select({ id: people.id }).from(people).where(and(
          eq(people.tenantId, actor.tenantId), eq(people.id, actor.personId), eq(people.active, true),
        ));
        if (!reader) throw denied();
        const [person] = await db.select({ name: people.name, version: people.rowVersion }).from(people).where(and(
          eq(people.tenantId, actor.tenantId), eq(people.id, personId), eq(people.active, true),
        ));
        if (!person) throw denied();
        return { resource, version: person.version, label: person.name, href: null };
      },
    }],
  };
}

function denied(): DomainError {
  return new DomainError(403, 'PERSON_RESOURCE_UNAVAILABLE', '人员不存在或当前不可引用');
}
