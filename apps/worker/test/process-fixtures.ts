import { randomBytes, randomUUID } from 'node:crypto';
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import type { Runtime } from '@yfp/database';
import type { ModulePreset } from '@yfp/contracts';
import { stat } from 'node:fs/promises';
import { dirname, isAbsolute, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

export const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

type ProcessExit = { code: number | null; signal: NodeJS.Signals | null };
type ProcessEvent = Record<string, unknown> & { event: string };
type EventWaiter = {
  event: string;
  resolve: (value: ProcessEvent) => void;
  reject: (reason: Error) => void;
};

type CommandOptions = {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  timeoutMs?: number;
  allowFailure?: boolean;
};

type CommandResult = ProcessExit & { stdout: string; stderr: string };

export class CapturedProcess {
  readonly child: ChildProcess;
  private stdoutOutput = '';
  private stderrOutput = '';
  private stdoutPending = '';
  private stderrPending = '';
  private readonly events: ProcessEvent[] = [];
  private readonly eventWaiters: EventWaiter[] = [];
  private exit: ProcessExit | null = null;
  private spawnError: Error | null = null;
  private readonly exitPromise: Promise<ProcessExit>;
  private resolveExit: (value: ProcessExit) => void;

  constructor(command: string, args: readonly string[], options: SpawnOptions = {}) {
    this.child = spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
    const exit = Promise.withResolvers<ProcessExit>();
    this.exitPromise = exit.promise;
    this.resolveExit = exit.resolve;
    this.child.stdout?.setEncoding('utf8');
    this.child.stderr?.setEncoding('utf8');
    this.child.stdout?.on('data', chunk => this.capture('stdout', chunk));
    this.child.stderr?.on('data', chunk => this.capture('stderr', chunk));
    this.child.once('error', error => {
      this.spawnError = error;
      this.exit ??= { code: null, signal: null };
      this.resolveExit(this.exit);
      this.rejectEventWaiters(error);
    });
    this.child.once('exit', (code, signal) => {
      this.exit = { code, signal };
      this.resolveExit(this.exit);
      this.rejectEventWaiters(new Error(`Process exited before the expected event: ${this.formatOutput()}`));
    });
  }

  get pid(): number {
    if (!this.child.pid) throw new Error('Child process did not receive a pid');
    return this.child.pid;
  }

  get stdout(): string {
    return this.stdoutOutput;
  }

  get stderr(): string {
    return this.stderrOutput;
  }

  async waitForExit(timeoutMs = 30_000): Promise<ProcessExit> {
    if (this.spawnError) throw new Error(`Failed to start child process: ${this.spawnError.message}`);
    if (this.exit) return this.exit;
    return withTimeout(this.exitPromise, timeoutMs, `Timed out waiting for child process exit: ${this.formatOutput()}`);
  }

  async waitForEvent(event: string, timeoutMs = 30_000): Promise<ProcessEvent> {
    const recorded = this.events.find(candidate => candidate.event === event);
    if (recorded) return recorded;
    if (this.spawnError) throw new Error(`Failed to start child process: ${this.spawnError.message}`);
    if (this.exit) throw new Error(`Process exited before event "${event}": ${this.formatOutput()}`);
    const pending = Promise.withResolvers<ProcessEvent>();
    this.eventWaiters.push({ event, resolve: pending.resolve, reject: pending.reject });
    return withTimeout(pending.promise, timeoutMs, `Timed out waiting for event "${event}": ${this.formatOutput()}`);
  }

  send(signal: NodeJS.Signals): void {
    if (this.exit) return;
    if (!this.child.kill(signal) && !this.exit) throw new Error(`Unable to send ${signal} to child process ${this.pid}`);
  }

  async stop(): Promise<void> {
    if (this.exit) return;
    this.child.kill('SIGCONT');
    this.child.kill('SIGTERM');
    try {
      await this.waitForExit(20_000);
    } catch {
      this.child.kill('SIGKILL');
      await this.waitForExit(10_000);
    }
  }

  formatOutput(): string {
    return JSON.stringify({ pid: this.child.pid ?? null, stdout: this.stdoutOutput, stderr: this.stderrOutput });
  }

  private capture(stream: 'stdout' | 'stderr', chunk: string): void {
    if (stream === 'stdout') {
      this.stdoutOutput += chunk;
      this.stdoutPending += chunk;
    } else {
      this.stderrOutput += chunk;
      this.stderrPending += chunk;
    }
    const pending = stream === 'stdout' ? this.stdoutPending : this.stderrPending;
    const completeLines = pending.split('\n');
    const remainder = completeLines.pop() ?? '';
    if (stream === 'stdout') this.stdoutPending = remainder;
    else this.stderrPending = remainder;
    for (const line of completeLines) this.recordJsonEvent(line);
  }

  private recordJsonEvent(line: string): void {
    let parsed: unknown;
    try { parsed = JSON.parse(line); } catch { return; }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)
      || !('event' in parsed) || typeof parsed.event !== 'string') return;
    const event = parsed as ProcessEvent;
    this.events.push(event);
    for (let index = this.eventWaiters.length - 1; index >= 0; index -= 1) {
      const waiter = this.eventWaiters[index]!;
      if (waiter.event !== event.event) continue;
      this.eventWaiters.splice(index, 1);
      waiter.resolve(event);
    }
  }

  private rejectEventWaiters(error: Error): void {
    for (const waiter of this.eventWaiters.splice(0)) waiter.reject(error);
  }
}

export type IsolatedPostgres = {
  readonly databaseUrl: string;
  dispose(): Promise<void>;
};

export async function startIsolatedPostgres(): Promise<IsolatedPostgres> {
  const password = randomBytes(24).toString('base64url');
  const name = `yfp-m07-worker-${randomUUID()}`;
  let started = false;
  try {
    const created = await runCommand('docker', [
      'run', '--rm', '-d', '--name', name,
      '--tmpfs', '/var/lib/postgresql/data',
      '--env', 'POSTGRES_USER=yfp',
      '--env', `POSTGRES_PASSWORD=${password}`,
      '--env', 'POSTGRES_DB=yfp_test',
      '--publish', '127.0.0.1::5432',
      'postgres:17.11-alpine',
    ], { timeoutMs: 30_000 });
    if (!created.stdout.trim()) throw new Error(`Docker did not return a container id: ${created.stderr}`);
    started = true;
    const inspected = await runCommand('docker', [
      'inspect', '--format', '{{(index (index .NetworkSettings.Ports "5432/tcp") 0).HostPort}}', name,
    ], { timeoutMs: 15_000 });
    const port = inspected.stdout.trim();
    if (!/^\d{2,5}$/.test(port)) throw new Error(`Docker returned an invalid PostgreSQL port: ${JSON.stringify(port)}`);
    const databaseUrl = `postgresql://yfp:${password}@127.0.0.1:${port}/yfp_test`;
    assertIsolatedDatabaseUrl(databaseUrl);
    await waitForCondition(
      'isolated PostgreSQL readiness',
      async () => (await runCommand('docker', ['exec', name, 'pg_isready', '--host=127.0.0.1', '--username=yfp', '--dbname=yfp_test'], {
        timeoutMs: 5_000, allowFailure: true,
      })).code === 0,
      ready => ready,
      30_000,
    );
    return {
      databaseUrl,
      dispose: async () => {
        if (!started) return;
        started = false;
        await runCommand('docker', ['rm', '--force', name], { timeoutMs: 30_000, allowFailure: true });
      },
    };
  } catch (error) {
    if (started) await runCommand('docker', ['rm', '--force', name], { timeoutMs: 30_000, allowFailure: true });
    throw error;
  }
}

export async function migrateIsolatedDatabase(databaseUrl: string): Promise<void> {
  assertIsolatedDatabaseUrl(databaseUrl);
  const migration = await compiledEntry('packages/database/dist/migrate.js');
  await runCommand(process.execPath, [migration, '--test'], {
    env: { ...process.env, DATABASE_URL: databaseUrl, TEST_DATABASE_URL: databaseUrl },
    timeoutMs: 60_000,
  });
}

export async function startCompiledWorker(input: {
  databaseUrl: string;
  modelBaseUrl: string;
  encryptionKey: string;
  preset?: ModulePreset;
  testPreload?: {
    path: string;
    environment?: Readonly<Record<string, string>>;
  };
}): Promise<{ process: CapturedProcess; ready: ProcessEvent & { instanceId: string } }> {
  assertIsolatedDatabaseUrl(input.databaseUrl);
  assertLoopbackHttpUrl(input.modelBaseUrl);
  const entry = await compiledEntry('apps/worker/dist/main.js');
  const env = { ...process.env };
  delete env.TEST_DATABASE_URL;
  env.DATABASE_URL = input.databaseUrl;
  env.YFP_MODULE_PRESET = input.preset ?? 'standard';
  env.ASSISTANT_MODEL_ENCRYPTION_KEY = input.encryptionKey;
  env.ASSISTANT_ALLOW_LOOPBACK_MODEL_URLS = 'true';
  const preload = input.testPreload
    ? await testPreloadEntry(input.testPreload.path)
    : null;
  if (input.testPreload?.environment) {
    for (const [name, value] of Object.entries(input.testPreload.environment)) {
      if (!name.startsWith('YFP_TEST_') || !value) {
        throw new Error(`Worker test preload environment must use a non-empty YFP_TEST_ name: ${name}`);
      }
      env[name] = value;
    }
  }
  const workerProcess = new CapturedProcess(
    globalThis.process.execPath,
    preload ? ['--import', preload, entry] : [entry],
    { cwd: projectRoot, env },
  );
  try {
    const event = await workerProcess.waitForEvent('worker_ready', 45_000);
    if (typeof event.instanceId !== 'string' || event.instanceId.length === 0) {
      throw new Error(`Worker readiness did not identify its instance: ${workerProcess.formatOutput()}`);
    }
    return { process: workerProcess, ready: event as ProcessEvent & { instanceId: string } };
  } catch (error) {
    await workerProcess.stop().catch(() => {});
    throw error;
  }
}

export async function reactivateDrainingBindingsForTest(
  pool: Runtime['pool'],
  databaseUrl: string,
  tenantId: string,
): Promise<void> {
  assertIsolatedDatabaseUrl(databaseUrl);
  const client = await pool.connect();
  try {
    await client.query('begin');
    const reopened = await client.query(
      "update tenant_module_bindings set state='enabled', epoch=epoch+1, row_version=row_version+1, updated_at=now() where tenant_id=$1 and state='draining'",
      [tenantId],
    );
    if (!reopened.rowCount) throw new Error(`No draining bindings to reactivate for tenant ${tenantId}`);
    await client.query('update tenant_module_graphs set version=version+1, updated_at=now() where tenant_id=$1', [tenantId]);
    await client.query('commit');
  } catch (error) {
    await client.query('rollback').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function waitForCondition<T>(
  label: string,
  read: () => Promise<T>,
  matches: (value: T) => boolean,
  timeoutMs = 15_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: T;
  for (;;) {
    last = await read();
    if (matches(last)) return last;
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${label}`);
    await delay(50);
  }
}

export function assertIsolatedDatabaseUrl(candidate: string): URL {
  const url = new URL(candidate);
  if (!['postgres:', 'postgresql:'].includes(url.protocol)
    || url.hostname !== '127.0.0.1'
    || url.pathname !== '/yfp_test'
    || url.username !== 'yfp'
    || !url.password
    || !url.port) {
    throw new Error(`Worker process tests require a loopback yfp_test URL, received ${candidate}`);
  }
  return url;
}

export function assertLoopbackHttpUrl(candidate: string): URL {
  const url = new URL(candidate);
  if (!['http:', 'https:'].includes(url.protocol)
    || !['127.0.0.1', '::1', 'localhost'].includes(url.hostname)
    || !url.port) {
    throw new Error(`Worker process tests require a loopback HTTP endpoint, received ${candidate}`);
  }
  return url;
}

async function compiledEntry(path: string): Promise<string> {
  const candidate = resolve(projectRoot, path);
  if (relative(projectRoot, candidate).startsWith('..')) throw new Error(`Compiled entry escapes the project root: ${path}`);
  const details = await stat(candidate).catch(() => null);
  if (!details?.isFile()) throw new Error(`Expected compiled entry is unavailable: ${candidate}`);
  return candidate;
}
async function testPreloadEntry(path: string): Promise<string> {
  const candidate = resolve(projectRoot, path);
  const fixtureDirectory = resolve(projectRoot, 'apps/worker/test');
  const fixtureRelative = relative(fixtureDirectory, candidate);
  if (isAbsolute(fixtureRelative) || fixtureRelative.startsWith('..')) {
    throw new Error(`Worker test preload must remain inside apps/worker/test: ${path}`);
  }
  const details = await stat(candidate).catch(() => null);
  if (!details?.isFile()) throw new Error(`Worker test preload is unavailable: ${candidate}`);
  return candidate;
}

async function runCommand(command: string, args: readonly string[], options: CommandOptions = {}): Promise<CommandResult> {
  const commandProcess = new CapturedProcess(command, args, { cwd: options.cwd ?? projectRoot, env: options.env ?? process.env });
  const exit = await commandProcess.waitForExit(options.timeoutMs);
  const result = { ...exit, stdout: commandProcess.stdout, stderr: commandProcess.stderr };
  if (!options.allowFailure && (exit.code !== 0 || exit.signal !== null)) {
    throw new Error(`Command failed: ${command} ${args.join(' ')} ${JSON.stringify(result)}`);
  }
  return result;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  const timeoutResult = Promise.withResolvers<T>();
  const timeout = setTimeout(() => timeoutResult.reject(new Error(message)), timeoutMs);
  return Promise.race([promise, timeoutResult.promise]).finally(() => {
    clearTimeout(timeout);
  });
}

function delay(milliseconds: number): Promise<void> {
  const deferred = Promise.withResolvers<void>();
  setTimeout(deferred.resolve, milliseconds);
  return deferred.promise;
}
