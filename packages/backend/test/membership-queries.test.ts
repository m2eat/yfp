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

/**
 * Whether someone may hold a work-item role depends on the project's handler scope: an open project lets any current
 * member hold it, so a duty filter written in SQL must also look at `handler_scope` (directly or through a helper).
 */
const DUTY_FILTER = /= any\(\$\{memberships\.duties\}\)/g;
const SCOPE_AWARE = /handler_scope|handlerScope|dutyHolderExists/;

/** The function around a match: from the last line starting a top-level or class member declaration to the next. */
function functionAt(source: string, index: number): string {
  const starts = [...source.slice(0, index).matchAll(/\n(?: {2})?(?:export )?(?:async |private |function |const )[^\n]*/g)];
  const start = starts.at(-1)?.index ?? 0;
  const next = source.slice(index).search(/\n(?: {2})?(?:export )?(?:async |private |function |const )/);
  return source.slice(start, next === -1 ? undefined : index + next);
}

describe('duty filters', () => {
  it('always consider the project handler scope', () => {
    const offenders: string[] = [];
    for (const file of readdirSync(SRC).filter(name => name.endsWith('.ts'))) {
      const source = readFileSync(join(SRC, file), 'utf8');
      for (const match of source.matchAll(DUTY_FILTER)) {
        if (!SCOPE_AWARE.test(functionAt(source, match.index))) offenders.push(`${file}:${source.slice(0, match.index).split('\n').length}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
