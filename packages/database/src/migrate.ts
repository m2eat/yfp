import pg from 'pg';
import { runReviewedSchemaMigrations } from './reviewed-migrations.js';

const testing = process.argv.includes('--test');
const connectionString = testing ? process.env.TEST_DATABASE_URL : process.env.DATABASE_URL;
if (!connectionString) throw new Error(testing ? 'TEST_DATABASE_URL is required' : 'DATABASE_URL is required');
if (testing && new URL(connectionString).pathname !== '/yfp_test') throw new Error('Test migrations require the isolated /yfp_test database');
const pool = new pg.Pool({ connectionString, max: 1 });
try {
  await runReviewedSchemaMigrations(pool);
  console.log('Database migrations applied');
  if (testing) {
    // Leftover tenants from earlier runs would otherwise be scheduled by every compiled Worker under test.
    const { rows } = await pool.query<{ name: string }>(
      `select quote_ident(tablename) as name from pg_tables where schemaname = 'public' and tablename <> 'schema_migration_ledger'`,
    );
    if (rows.length > 0) await pool.query(`truncate ${rows.map(row => row.name).join(', ')} cascade`);
    await pool.query(`do $$ begin if to_regclass('pgboss.job') is not null then truncate pgboss.job; end if; end $$`);
    console.log('Test database reset');
  }
} finally {
  await pool.end();
}
