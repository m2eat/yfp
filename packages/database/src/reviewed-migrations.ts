import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';

const lockKey = 487328192;
const migrationFolder = fileURLToPath(new URL('../migrations', import.meta.url));
const journalPath = `${migrationFolder}/meta/_journal.json`;
const validTag = /^\d{4}_[a-z0-9_]+$/;

type JournalEntry = Readonly<{ tag: string; when: number }>;
type ReviewedMigration = Readonly<{ tag: string; when: number; hash: string; statements: readonly string[] }>;

/** Executes only journaled repository migrations and leaves durable start/failure evidence for every attempted step. */
export async function runReviewedSchemaMigrations(pool: pg.Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('select pg_advisory_lock($1)', [lockKey]);
    await ensureLedgers(client);
    const migrations = await reviewedMigrations();
    for (const migration of migrations) await applyMigration(client, migration);
  } finally {
    await client.query('select pg_advisory_unlock($1)', [lockKey]).catch(() => {});
    client.release();
  }
}

async function ensureLedgers(client: pg.PoolClient): Promise<void> {
  await client.query('create schema if not exists drizzle');
  await client.query(`create table if not exists drizzle.__drizzle_migrations (
    id serial primary key,
    hash text not null,
    created_at bigint
  )`);
  await client.query(`create table if not exists schema_migration_ledger (
    tag text primary key,
    hash text not null check (hash ~ '^[a-f0-9]{64}$'),
    status text not null check (status in ('running','completed','failed')),
    started_at timestamptz not null default clock_timestamp(),
    completed_at timestamptz,
    failure_code text,
    check ((status = 'running' and completed_at is null and failure_code is null)
      or (status = 'completed' and completed_at is not null and failure_code is null)
      or (status = 'failed' and completed_at is not null and failure_code is not null))
  )`);
}

async function reviewedMigrations(): Promise<ReviewedMigration[]> {
  const raw = JSON.parse(await readFile(journalPath, 'utf8')) as { entries?: unknown };
  if (!Array.isArray(raw.entries)) throw new Error('Reviewed migration journal is invalid');
  const migrations: ReviewedMigration[] = [];
  let previous = -1;
  for (const entry of raw.entries) {
    if (!entry || typeof entry !== 'object') throw new Error('Reviewed migration journal contains an invalid entry');
    const { tag, when } = entry as Partial<JournalEntry>;
    if (typeof tag !== 'string' || !validTag.test(tag) || typeof when !== 'number' || !Number.isSafeInteger(when) || when <= previous) {
      throw new Error('Reviewed migration journal is not a strictly ordered fixed migration list');
    }
    previous = when;
    const source = await readFile(`${migrationFolder}/${tag}.sql`, 'utf8');
    migrations.push(Object.freeze({
      tag,
      when,
      hash: createHash('sha256').update(source).digest('hex'),
      statements: Object.freeze(source.split('--> statement-breakpoint')),
    }));
  }
  return migrations;
}

async function applyMigration(client: pg.PoolClient, migration: ReviewedMigration): Promise<void> {
  const existing = await client.query<{ hash: string }>(
    'select hash from drizzle.__drizzle_migrations where created_at = $1 order by id desc limit 1',
    [migration.when],
  );
  if (existing.rows[0]) {
    if (existing.rows[0].hash !== migration.hash) throw new Error(`Reviewed migration hash mismatch for ${migration.tag}`);
    await completeLedger(client, migration);
    return;
  }
  await client.query(`insert into schema_migration_ledger (tag, hash, status, started_at, completed_at, failure_code)
    values ($1, $2, 'running', clock_timestamp(), null, null)
    on conflict (tag) do update set hash = excluded.hash, status = 'running', started_at = excluded.started_at,
      completed_at = null, failure_code = null`, [migration.tag, migration.hash]);
  try {
    await client.query('begin');
    for (const statement of migration.statements) {
      if (statement.trim()) await client.query(statement);
    }
    await client.query('insert into drizzle.__drizzle_migrations (hash, created_at) values ($1, $2)', [migration.hash, migration.when]);
    await client.query('commit');
  } catch (error) {
    await client.query('rollback').catch(() => {});
    const failureCode = error instanceof Error ? error.name.slice(0, 200) : 'MIGRATION_FAILED';
    await client.query(`update schema_migration_ledger set status = 'failed', completed_at = clock_timestamp(), failure_code = $2 where tag = $1`, [migration.tag, failureCode]);
    throw error;
  }
  await completeLedger(client, migration);
}

async function completeLedger(client: pg.PoolClient, migration: ReviewedMigration): Promise<void> {
  await client.query(`insert into schema_migration_ledger (tag, hash, status, started_at, completed_at, failure_code)
    values ($1, $2, 'completed', clock_timestamp(), clock_timestamp(), null)
    on conflict (tag) do update set hash = excluded.hash, status = 'completed', completed_at = excluded.completed_at, failure_code = null`, [migration.tag, migration.hash]);
  const control = await client.query<{ exists: string | null }>(`select to_regclass('public.deployment_controls')::text as exists`);
  if (control.rows[0]?.exists) {
    await client.query(`update deployment_controls set current_schema_version = $1, updated_at = clock_timestamp() where id = 'global'`, [migration.tag]);
  }
}
