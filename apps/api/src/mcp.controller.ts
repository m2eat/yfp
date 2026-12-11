import { Body, Controller, Delete, Get, HttpCode, Post, Query, Req, Res } from '@nestjs/common';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { AccessTokenService, OAuthError, validOrigin, type AccessTokenPrincipal } from '@yfp/backend/access-tokens';
import { AuthService } from '@yfp/backend/auth';
import { DomainError } from '@yfp/backend/errors';
import { MCP_INSTRUCTIONS, McpService } from '@yfp/backend/mcp';
import type { Request, Response } from 'express';

/**
 * The MCP server (Streamable HTTP, stateless, JSON responses) at `<APP_ORIGIN>/mcp`, and the OAuth 2.1 authorization
 * server external Agents use to obtain a token for it: discovery documents, dynamic client registration, the token and
 * revocation endpoints, and the consent decision the Web consent page (`/oauth/authorize`) submits.
 */

const SCOPES = ['read', 'write'];

function appOrigin(): string {
  const origin = validOrigin(process.env.APP_ORIGIN);
  if (!origin) throw new DomainError(503, 'APP_ORIGIN_NOT_CONFIGURED', '站点地址尚未配置');
  return origin;
}

function resourceMetadataUrl(origin: string): string {
  return `${origin}/.well-known/oauth-protected-resource/mcp`;
}

function sendOAuthError(response: Response, error: unknown): void {
  if (error instanceof OAuthError) {
    response.status(error.status).json({ error: error.code, error_description: error.description });
    return;
  }
  throw error;
}

@Controller()
export class McpController {
  constructor(private readonly auth: AuthService, private readonly tokens: AccessTokenService, private readonly mcp: McpService) {}

  @Post('mcp')
  async post(@Req() request: Request, @Res() response: Response): Promise<void> {
    const principal = await this.tokens.authenticate(request.headers.authorization);
    if (!principal) {
      const origin = appOrigin();
      const presented = typeof request.headers.authorization === 'string';
      response.setHeader('WWW-Authenticate', `Bearer resource_metadata="${resourceMetadataUrl(origin)}"${presented ? ', error="invalid_token"' : ''}`);
      response.status(401).json({ error: { code: 'UNAUTHENTICATED', message: presented ? '令牌无效、已过期或已撤销' : '需要访问令牌' } });
      return;
    }
    await this.mcp.assertAllowed(principal);
    const server = this.server(principal);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    response.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(request, response, request.body);
  }

  @Get('mcp')
  notStreamed(@Res() response: Response): void {
    response.setHeader('Allow', 'POST');
    response.status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: '本服务不提供 SSE 推送，请使用 POST' }, id: null });
  }

  @Delete('mcp')
  noSession(@Res() response: Response): void {
    response.setHeader('Allow', 'POST');
    response.status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: '本服务不保留会话' }, id: null });
  }

  /** RFC 9728: where clients find out which authorization server issues tokens for `/mcp`. */
  @Get(['.well-known/oauth-protected-resource', '.well-known/oauth-protected-resource/mcp'])
  protectedResource() {
    const origin = appOrigin();
    return {
      resource: `${origin}/mcp`, authorization_servers: [origin], scopes_supported: SCOPES, bearer_methods_supported: ['header'],
      resource_name: 'YFP 研发协作',
    };
  }

  /** RFC 8414: the authorization server's endpoints. Authorization is the Web consent page; the rest are API calls. */
  @Get('.well-known/oauth-authorization-server')
  authorizationServer() {
    const origin = appOrigin();
    return {
      issuer: origin,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/api/v1/oauth/token`,
      registration_endpoint: `${origin}/api/v1/oauth/register`,
      revocation_endpoint: `${origin}/api/v1/oauth/revoke`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      revocation_endpoint_auth_methods_supported: ['none'],
      scopes_supported: SCOPES,
      authorization_response_iss_parameter_supported: true,
    };
  }

  @Post('oauth/register')
  async register(@Body() body: unknown, @Res() response: Response): Promise<void> {
    try {
      response.status(201).json(await this.tokens.registerClient(body));
    } catch (error) {
      sendOAuthError(response, error);
    }
  }

  @Post('oauth/token')
  async token(@Body() body: unknown, @Res() response: Response): Promise<void> {
    try {
      response.setHeader('Pragma', 'no-cache');
      response.status(200).json(await this.tokens.exchange(body));
    } catch (error) {
      sendOAuthError(response, error);
    }
  }

  @Post('oauth/revoke')
  async revoke(@Body() body: unknown, @Res() response: Response): Promise<void> {
    try {
      await this.tokens.revokeSecret(body);
      response.status(200).end();
    } catch (error) {
      sendOAuthError(response, error);
    }
  }

  /** The consent page asks what it is about to grant; an unknown client or redirect is refused here, without redirecting. */
  @Get('oauth/authorize/preview')
  preview(@Req() request: Request, @Query() query: Record<string, unknown>) {
    return this.tokens.authorizePreview(this.auth.requireActor(request), query as never);
  }

  @Post('oauth/authorize')
  @HttpCode(200)
  decide(@Req() request: Request, @Body() body: unknown) {
    return this.tokens.authorize(this.auth.requireActor(request), body as never);
  }

  private server(principal: AccessTokenPrincipal): Server {
    const server = new Server({ name: 'yfp', title: 'YFP 研发协作', version: '1.0.0' }, { capabilities: { tools: {} }, instructions: MCP_INSTRUCTIONS });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: await this.mcp.listTools(principal) }));
    server.setRequestHandler(CallToolRequestSchema, async call => this.mcp.callTool(principal, call.params.name, call.params.arguments ?? {}));
    return server;
  }
}
