import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { builtinModuleCatalog } from '@yfp/contracts';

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

describe('bootstrap module control', () => {
  it('provisions every builtin module and the first team, and remains idempotent on a second CLI invocation', async () => {
    await runBootstrap();
    const db = pool!;
    const tenant = await db.query<{ id: string }>('select id from tenants where feishu_tenant_key=$1', [tenantKey]);
    const tenantId = tenant.rows[0]?.id;
    if (!tenantId) throw new Error('Bootstrap did not create its tenant');

    const graph = await db.query<{ version: number; preset: string; manifest_hash: string }>(
      'select version,preset,manifest_hash from tenant_module_graphs where tenant_id=$1',
      [tenantId],
    );
    expect(graph.rows).toEqual([expect.objectContaining({ version: 1, preset: 'standard', manifest_hash: expect.stringMatching(/^[a-f0-9]{64}$/) })]);
    const bindings = await db.query<{
      module_id: string;
      state: string;
      epoch: number;
      configuration_version: number;
      row_version: number;
      protected: boolean;
    }>(
      'select module_id,state,epoch,configuration_version,row_version,protected from tenant_module_bindings where tenant_id=$1 order by module_id',
      [tenantId],
    );
    expect(bindings.rows.map(row => row.module_id)).toEqual(Object.keys(builtinModuleCatalog).sort());
    expect(bindings.rows.every(row => row.state === 'enabled' && row.epoch === 1)).toBe(true);
    const teams = await db.query<{ count: string }>('select count(*)::text as count from teams where tenant_id=$1', [tenantId]);
    expect(teams.rows[0]?.count).toBe('1');

    await runBootstrap();
    const replayGraph = await db.query<{ version: number; preset: string; manifest_hash: string }>(
      'select version,preset,manifest_hash from tenant_module_graphs where tenant_id=$1',
      [tenantId],
    );
    const replayBindings = await db.query<{
      module_id: string;
      state: string;
      epoch: number;
      configuration_version: number;
      row_version: number;
      protected: boolean;
    }>(
      'select module_id,state,epoch,configuration_version,row_version,protected from tenant_module_bindings where tenant_id=$1 order by module_id',
      [tenantId],
    );
    expect(replayGraph.rows).toEqual(graph.rows);
    expect(replayBindings.rows).toEqual(bindings.rows);
  }, 30_000);
});
