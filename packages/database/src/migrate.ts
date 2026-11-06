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
} finally {
  await pool.end();
}
