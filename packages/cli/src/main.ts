#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { CliError, YfpClient, forgetConnection, loadConnection, normalizeUrl, saveConnection, ToolError, configPath } from './connection.js';
import { formatPlan, type Plan } from './plan-format.js';

const HELP = `yfp —— YFP 命令行（经 MCP，以令牌所属用户的身份与权限执行）

登录
  yfp login --url <部署地址> --token <个人令牌>   保存连接（令牌在“个人设置 → 连接外部 Agent”生成）
  yfp logout                                     删除保存的连接
  环境变量 YFP_URL、YFP_TOKEN 优先于保存的连接

通用
  yfp tools [--json]                             列出可用工具
  yfp call <工具名> [JSON 参数 | @文件 | -]       调用任意工具，输出 JSON
  yfp projects                                   列出可访问的项目

组织初始化清单（仅组织管理员）
  yfp setup export [-o org.yaml] [--json]        导出当前组织为清单
  yfp setup plan -f org.yaml                     对比清单与现状，不修改数据
  yfp setup apply -f org.yaml                    生成待确认操作，在网页上确认一次后整批执行
`;

async function main(argv: string[]): Promise<void> {
  const [command, ...rest] = argv;
  switch (command) {
    case undefined: case 'help': case '-h': case '--help':
      process.stdout.write(HELP);
      return;
    case 'login': return login(rest);
    case 'logout':
      await forgetConnection();
      process.stdout.write(`已删除 ${configPath()}\n`);
      return;
    case 'tools': return tools(rest);
    case 'call': return call(rest);
    case 'projects': return withClient(async client => print(await client.call('yfp_list_projects')));
    case 'setup': return setup(rest);
    default:
      throw new CliError(`未知命令：${command}\n\n${HELP}`);
  }
}

async function login(args: string[]): Promise<void> {
  const { values } = parseArgs({ args, options: { url: { type: 'string' }, token: { type: 'string' } } });
  const url = values.url ?? process.env.YFP_URL;
  const token = values.token ?? process.env.YFP_TOKEN;
  if (!url || !token) throw new CliError('用法：yfp login --url <部署地址> --token <个人令牌>');
  const connection = { url: normalizeUrl(url), token: token.trim() };
  const client = await YfpClient.connect(connection);
  try {
    const available = await client.tools();
    await saveConnection(connection);
    process.stdout.write(`已连接 ${connection.url}，可用工具 ${available.length} 个；连接保存在 ${configPath()}\n`);
  } finally {
    await client.close();
  }
}

async function tools(args: string[]): Promise<void> {
  const { values } = parseArgs({ args, options: { json: { type: 'boolean' } } });
  await withClient(async client => {
    const list = await client.tools();
    if (values.json) return print(list);
    const width = Math.max(...list.map(tool => tool.name.length));
    for (const tool of list) {
      process.stdout.write(`${tool.name.padEnd(width)}  ${tool.readOnly ? '读' : '写'}  ${tool.description.split('\n')[0]!.slice(0, 80)}\n`);
    }
  });
}

async function call(args: string[]): Promise<void> {
  const [name, input] = args;
  if (!name) throw new CliError('用法：yfp call <工具名> [JSON 参数 | @文件 | -]');
  const parsed = input === undefined ? {} : JSON.parse(await source(input));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new CliError('参数必须是 JSON 对象');
  await withClient(async client => print(await client.call(name, parsed as Record<string, unknown>)));
}

async function setup(args: string[]): Promise<void> {
  const [action, ...rest] = args;
  const { values } = parseArgs({
    args: rest,
    options: { file: { type: 'string', short: 'f' }, output: { type: 'string', short: 'o' }, json: { type: 'boolean' } },
  });
  if (action === 'export') {
    await withClient(async client => {
      const manifest = await client.call('identity_export_org_setup');
      const text = values.json || values.output?.endsWith('.json') ? `${JSON.stringify(manifest, null, 2)}\n` : stringifyYaml(manifest, { lineWidth: 0 });
      if (values.output) {
        await writeFile(values.output, text);
        process.stdout.write(`已导出到 ${values.output}\n`);
      } else process.stdout.write(text);
    });
    return;
  }
  if (action !== 'plan' && action !== 'apply') throw new CliError('用法：yfp setup export|plan|apply [-f 清单文件]');
  if (!values.file) throw new CliError(`用法：yfp setup ${action} -f <清单文件，YAML 或 JSON；- 表示标准输入>`);
  const manifest = parseManifest(await source(values.file), values.file);
  await withClient(async client => {
    const plan = await client.call<Plan>('identity_plan_org_setup', { manifest });
    if (values.json && action === 'plan') return print(plan);
    process.stdout.write(formatPlan(plan));
    if (plan.problems.length > 0) throw new CliError('清单有问题，未执行。', 2);
    if (action === 'plan' || plan.steps.length === 0) return;
    const prepared = await client.call<{ status?: string; confirmUrl?: string; expiresAt?: string; note?: string }>('identity_apply_org_setup', { manifest, planHash: plan.planHash });
    if (prepared.status === 'awaiting_confirmation' && prepared.confirmUrl) {
      process.stdout.write(`\n已生成待确认操作，尚未执行。请在浏览器中确认：\n  ${prepared.confirmUrl}\n`);
      if (prepared.expiresAt) process.stdout.write(`确认期限：${prepared.expiresAt}\n`);
      process.stdout.write('确认后可再次运行 yfp setup plan -f <清单> 核对，应显示“无需变更”。\n');
      return;
    }
    print(prepared);
  });
}

function parseManifest(text: string, file: string): unknown {
  try {
    return file.endsWith('.json') ? JSON.parse(text) : parseYaml(text);
  } catch (error) {
    throw new CliError(`无法解析 ${file}：${(error as Error).message}`);
  }
}

/** A literal, `@file`, a file path (for -f) or `-` for standard input. */
async function source(value: string): Promise<string> {
  if (value === '-') {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks).toString('utf8');
  }
  if (value.startsWith('@')) return readFile(value.slice(1), 'utf8');
  if (value.trimStart().startsWith('{')) return value;
  return readFile(value, 'utf8');
}

async function withClient(run: (client: YfpClient) => Promise<void>): Promise<void> {
  const client = await YfpClient.connect(await loadConnection());
  try {
    await run(client);
  } finally {
    await client.close();
  }
}

function print(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

main(process.argv.slice(2)).catch(error => {
  if (error instanceof ToolError && error.details?.problems) {
    process.stderr.write(`${error.message}\n${JSON.stringify(error.details.problems, null, 2)}\n`);
    process.exit(error.exitCode);
  }
  if (error instanceof CliError) {
    process.stderr.write(`${error.message}\n`);
    process.exit(error.exitCode);
  }
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exit(1);
});
