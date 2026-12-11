import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

/**
 * How the CLI reaches a YFP deployment: its MCP endpoint with one of the person's access tokens, so every command runs
 * under the same qualifications, Agent policy, confirmation and audit as any other external Agent (F1.5).
 */

export type Connection = { url: string; token: string };

export class CliError extends Error {
  constructor(message: string, readonly exitCode = 1) {
    super(message);
  }
}

/** A tool call that the server answered with an error, carrying its code and details. */
export class ToolError extends CliError {
  constructor(readonly code: string, message: string, readonly details?: Record<string, unknown>) {
    super(`${message}（${code}）`);
  }
}

export function configPath(): string {
  const base = process.env.XDG_CONFIG_HOME?.trim() || join(homedir(), '.config');
  return join(base, 'yfp', 'config.json');
}

/** The saved connection, overridden by YFP_URL and YFP_TOKEN. */
export async function loadConnection(): Promise<Connection> {
  let saved: Partial<Connection> = {};
  try {
    saved = JSON.parse(await readFile(configPath(), 'utf8')) as Partial<Connection>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new CliError(`无法读取 ${configPath()}：${(error as Error).message}`);
  }
  const url = process.env.YFP_URL?.trim() || saved.url;
  const token = process.env.YFP_TOKEN?.trim() || saved.token;
  if (!url || !token) throw new CliError('尚未登录：先运行 yfp login --url <部署地址> --token <个人令牌>（令牌在“个人设置 → 连接外部 Agent”生成），或设置 YFP_URL 与 YFP_TOKEN。');
  return { url: normalizeUrl(url), token };
}

export async function saveConnection(connection: Connection): Promise<void> {
  const path = configPath();
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, `${JSON.stringify(connection, null, 2)}\n`, { mode: 0o600 });
  await chmod(path, 0o600);
}

export async function forgetConnection(): Promise<void> {
  await rm(configPath(), { force: true });
}

export function normalizeUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new CliError(`部署地址无效：${value}`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new CliError('部署地址须以 http:// 或 https:// 开头');
  return url.origin;
}

export type ToolInfo = { name: string; description: string; readOnly: boolean; inputSchema: Record<string, unknown> };

/** An open MCP session; close it when done. */
export class YfpClient {
  private constructor(private readonly client: Client) {}

  static async connect(connection: Connection): Promise<YfpClient> {
    const transport = new StreamableHTTPClientTransport(new URL('/mcp', connection.url), {
      requestInit: { headers: { Authorization: `Bearer ${connection.token}` } },
    });
    const client = new Client({ name: 'yfp-cli', version: '0.1.0' });
    try {
      await client.connect(transport);
    } catch (error) {
      throw new CliError(`无法连接 ${connection.url}：${describe(error)}`);
    }
    return new YfpClient(client);
  }

  async tools(): Promise<ToolInfo[]> {
    const { tools } = await this.client.listTools();
    return tools.map(tool => ({
      name: tool.name, description: tool.description ?? '', readOnly: tool.annotations?.readOnlyHint === true,
      inputSchema: tool.inputSchema as Record<string, unknown>,
    }));
  }

  /** Calls a tool and returns its JSON answer; an error answer is thrown as a ToolError. */
  async call<T = unknown>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const result = await this.client.callTool({ name, arguments: args });
    const content = Array.isArray(result.content) ? result.content as Array<{ type: string; text?: string }> : [];
    const text = content.find(item => item.type === 'text')?.text ?? 'null';
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      value = text;
    }
    if (result.isError) {
      const error = (value as { error?: { code?: string; message?: string; details?: Record<string, unknown> } } | null)?.error;
      throw new ToolError(error?.code ?? 'TOOL_ERROR', error?.message ?? String(text), error?.details);
    }
    return value as T;
  }

  async close(): Promise<void> {
    await this.client.close();
  }
}

function describe(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/401|unauthori[sz]ed/i.test(message)) return '令牌无效、已过期或已撤销';
  if (/403/.test(message)) return '没有使用外部 Agent（MCP）的权限，请联系管理员开通';
  return message;
}
