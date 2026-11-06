import pg from 'pg';
import { writeFileSync } from 'node:fs';
const pool = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 1 });
const counts = new Map(); const slow = new Map();
const end = Date.now() + 120_000;
while (Date.now() < end) {
  const { rows } = await pool.query(`select wait_event_type, wait_event, state, now()-query_start as age, left(regexp_replace(query, '\\s+', ' ', 'g'), 140) q
    from pg_stat_activity where datname='yfp_test' and pid <> pg_backend_pid() and state <> 'idle'`);
  for (const r of rows) {
    const k = `${r.wait_event_type ?? '-'}:${r.wait_event ?? '-'} | ${r.q}`;
    counts.set(k, (counts.get(k) ?? 0) + 1);
    const ms = (r.age?.seconds ?? 0) * 1000 + (r.age?.milliseconds ?? 0);
    if (ms > 1000) slow.set(r.q, Math.max(slow.get(r.q) ?? 0, ms));
  }
  writeFileSync('/private/tmp/claude-501/pgsample.txt',
    [...counts].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, v]) => `${v}\t${k}`).join('\n') + '\n\nSLOW(>1s):\n' +
    [...slow].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([k, v]) => `${v}ms\t${k}`).join('\n'));
  await new Promise(r => setTimeout(r, 500));
}
await pool.end();
