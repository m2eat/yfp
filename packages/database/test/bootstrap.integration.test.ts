import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';

const execFileAsync = promisify(execFile);
const tenantKey = `bootstrap_${randomUUID()}`;
const appId = `bootstrap-test-${randomUUID()}`;
const openId = `ou_${randomUUID().replaceAll('-', '')}`;
let testDatabaseUrl: string;
let pool: pg.Pool | undefined;

beforeAll(async () => {
  const candidate = process.env.TEST_DATABASE_URL;
  if (!candidate || new URL(candidate).pathname !== '/yfp_test') {
    throw new Error('Bootstrap module tests require the isolated /yfp_test database');
  }
  testDatabaseUrl = candidate;
  pool = new pg.Pool({ connectionString: testDatabaseUrl, max: 1 });
  await pool.query('select 1');
});

afterAll(async () => {
  if (!pool) return;
  const { rows } = await pool.query<{ id: string }>('select id from tenants where feishu_tenant_key=$1', [tenantKey]);
  for (const { id: tenantId } of rows) {
    await pool.query('delete from tenant_module_operations where tenant_id=$1', [tenantId]);
    await pool.query('delete from audit_events where tenant_id=$1', [tenantId]);
    await pool.query('delete from tenant_module_bindings where tenant_id=$1', [tenantId]);
    await pool.query('delete from tenant_module_graphs where tenant_id=$1', [tenantId]);
    await pool.query('delete from external_identities where tenant_id=$1', [tenantId]);
    await pool.query('delete from role_grants where tenant_id=$1', [tenantId]);
    await pool.query('delete from people where tenant_id=$1', [tenantId]);
    await pool.query('delete from teams where tenant_id=$1', [tenantId]);
    await pool.query('delete from tenants where id=$1', [tenantId]);
  }
  await pool.end();
});

async function runBootstrap(): Promise<void> {
  const env = { ...process.env };
  delete env.OPENAI_API_KEY;
  delete env.OPENAI_MODEL;
  await execFileAsync(process.execPath, [fileURLToPath(new URL('../dist/bootstrap.js', import.meta.url))], {
    env: {
      ...env,
      DATABASE_URL: testDatabaseUrl,
      FEISHU_APP_ID: appId,
      FEISHU_TENANT_KEY: tenantKey,
      BOOTSTRAP_ADMIN_OPEN_ID: openId,
      BOOTSTRAP_ADMIN_NAME: '预置管理员',
      BOOTSTRAP_TENANT_NAME: '预置租户',
      BOOTSTRAP_TEAM_NAME: '预置团队',
    },
  });
}

describe('bootstrap', () => {
  it('creates the tenant, administrator and first team, and remains idempotent on a second CLI invocation', async () => {
    await runBootstrap();
    const db = pool!;
    const snapshot = async () => {
      const tenant = await db.query<{ id: string }>('select id from tenants where feishu_tenant_key=$1', [tenantKey]);
      const tenantId = tenant.rows[0]?.id;
      if (!tenantId) throw new Error('Bootstrap did not create its tenant');
      const count = async (sql: string) => (await db.query<{ count: string }>(sql, [tenantId])).rows[0]?.count;
      return {
        tenants: tenant.rows.length,
        people: await count('select count(*)::text as count from people where tenant_id=$1'),
        teams: await count('select count(*)::text as count from teams where tenant_id=$1'),
        admins: await count("select count(*)::text as count from role_grants where tenant_id=$1 and role_key='identity.organization-admin'"),
      };
    };
    const first = await snapshot();
    expect(first).toEqual({ tenants: 1, people: '1', teams: '1', admins: '1' });
    await runBootstrap();
    expect(await snapshot()).toEqual(first);
  }, 30_000);
});
