import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A `memberships` row outlives its grant: expiry only touches `role_grants`. A query that reads memberships without
 * also consulting the grant treats people whose project access has lapsed as members. Every statement that reads the
 * table must therefore join `currentMembershipGrant` / `workProjectGrantPredicate`, or read the grants alongside
 * (`roleGrants`) when it manages the rows themselves.
 */
const SRC = join(import.meta.dirname, '../src');
const READ = /\b(?:from|innerJoin|leftJoin|rightJoin|fullJoin)\(memberships\b/g;
const GRANT_AWARE = /currentMembershipGrant|workProjectGrantPredicate|roleGrants/;

/** The statement around a match: from the previous `;` (or block start) to the next `;`. */
function statementAt(source: string, index: number): string {
  const start = Math.max(source.lastIndexOf(';', index), source.lastIndexOf('{\n', index));
  const end = source.indexOf(';', index);
  return source.slice(start + 1, end === -1 ? undefined : end);
}

describe('membership queries', () => {
  it('never read memberships without consulting the project grant', () => {
    const offenders: string[] = [];
    for (const file of readdirSync(SRC).filter(name => name.endsWith('.ts') && name !== 'work-memberships.ts')) {
      const source = readFileSync(join(SRC, file), 'utf8');
      for (const match of source.matchAll(READ)) {
        if (!GRANT_AWARE.test(statementAt(source, match.index))) {
          offenders.push(`${file}:${source.slice(0, match.index).split('\n').length}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
