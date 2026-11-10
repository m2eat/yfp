import { Body, Controller, Get, Param, Patch, Post, Req, Res, StreamableFile } from '@nestjs/common';
import {
  assistantScopeInputSchema,
  assistantMessageInputSchema,
  assistantRunInputSchema,
  assistantSessionInputSchema,
  assistantSettingsInputSchema,
  idSchema,
  type RunEventView,
} from '@yfp/contracts';
import { AgentService } from '@yfp/backend/agent';
import { AgentFileService } from '@yfp/backend/agent-files';
import { AuthService } from '@yfp/backend/auth';
import { DomainError } from '@yfp/backend/errors';
import type { Request, Response } from 'express';

const SSE_POLL_MS = 2_000;
const SSE_MAX_LIFETIME_MS = 55_000;

@Controller()
export class AgentController {
  constructor(
    private readonly auth: AuthService,
    private readonly agent: AgentService,
    private readonly files: AgentFileService,
  ) {}

  @Get('assistant/runs/:id/files')
  listRunFiles(@Req() request: Request, @Param('id') id: unknown) {
    return this.files.listForRun(this.auth.requireActor(request), idSchema.parse(id));
  }

  @Get('assistant/files/:id/download')
  async downloadFile(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Param('id') id: unknown) {
    const file = await this.files.download(this.auth.requireActor(request), idSchema.parse(id));
    response.setHeader('Content-Disposition', attachmentDisposition(file.name));
    response.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
    return new StreamableFile(file.content, { type: file.mimeType });
  }
  @Get('assistant/capabilities')
  capabilities(@Req() request: Request) {
    return this.agent.capabilities(this.auth.requireActor(request));
  }

  @Get('assistant/settings')
  getSettings(@Req() request: Request) {
    return this.agent.getSettings(this.auth.requireActor(request));
  }

  @Patch('assistant/settings')
  updateSettings(@Req() request: Request, @Body() body: unknown) {
    return this.agent.updateSettings(
      this.auth.requireActor(request),
      assistantSettingsInputSchema.parse(body),
    );
  }

  @Get('assistant/sessions')
  listSessions(@Req() request: Request) {
    return this.agent.listSessions(this.auth.requireActor(request));
  }

  @Post('assistant/sessions')
  createSession(@Req() request: Request, @Body() body: unknown) {
    return this.agent.createSession(
      this.auth.requireActor(request),
      assistantSessionInputSchema.parse(body),
    );
  }

  @Post('assistant/mentions')
  searchMentions(@Req() request: Request, @Body() body: unknown) {
    return this.agent.mentions(this.auth.requireActor(request), body);
  }

  @Post('assistant/commands')
  listCommands(@Req() request: Request, @Body() body: unknown) {
    return this.agent.commands(this.auth.requireActor(request), assistantScopeInputSchema.parse((body as { scope?: unknown } | null)?.scope));
  }

  @Get('assistant/sessions/:id')
  getSession(@Req() request: Request, @Param('id') id: unknown) {
    return this.agent.getSession(this.auth.requireActor(request), idSchema.parse(id));
  }

  @Post('assistant/sessions/:id/compact')
  compactSession(@Req() request: Request, @Param('id') id: unknown) {
    return this.agent.compactSession(this.auth.requireActor(request), idSchema.parse(id));
  }


  @Post('assistant/sessions/:id/messages')
  sendMessage(
    @Req() request: Request,
    @Param('id') id: unknown,
    @Body() body: unknown,
  ) {
    return this.agent.sendMessage(
      this.auth.requireActor(request),
      idSchema.parse(id),
      assistantMessageInputSchema.parse(body),
    );
  }

  @Get('assistant/runs')
  listRuns(@Req() request: Request) {
    return this.agent.listRuns(this.auth.requireActor(request));
  }

  @Get('assistant/runs/:id')
  getRun(@Req() request: Request, @Param('id') id: unknown) {
    return this.agent.getRun(this.auth.requireActor(request), idSchema.parse(id));
  }

  @Post('assistant/runs/:id/cancel')
  cancelRun(@Req() request: Request, @Param('id') id: unknown) {
    return this.agent.cancelRun(this.auth.requireActor(request), idSchema.parse(id));
  }

  @Post('assistant/runs/:id/retry')
  retryRun(@Req() request: Request, @Param('id') id: unknown) {
    return this.agent.retryRun(this.auth.requireActor(request), idSchema.parse(id));
  }

  @Post('assistant/runs/:id/inputs')
  queueRunInput(@Req() request: Request, @Param('id') id: unknown, @Body() body: unknown) {
    return this.agent.queueRunInput(
      this.auth.requireActor(request),
      idSchema.parse(id),
      assistantRunInputSchema.parse(body),
    );
  }

  @Get('assistant/runs/:id/events')
  async events(
    @Req() request: Request,
    @Param('id') id: unknown,
    @Res() response: Response,
  ): Promise<void> {
    this.auth.requireActor(request);
    const runId = idSchema.parse(id);
    const session = await this.auth.authenticate(request);
    if (!session) throw new DomainError(401, 'unauthenticated', '会话已失效');
    const snapshot = await this.agent.getRun(session.actor, runId);

    response.status(200);
    response.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    response.setHeader('Cache-Control', 'no-cache, no-transform');
    response.setHeader('Connection', 'keep-alive');
    response.flushHeaders();
    writeSse(response, 'snapshot', { run: snapshot });
    if (snapshot.status === 'succeeded' || snapshot.status === 'failed' || snapshot.status === 'cancelled') {
      response.end();
      return;
    }

    let cursor = parseCursor(request.headers['last-event-id']);
    let closed = false;
    let polling = false;
    let pollTimer: NodeJS.Timeout | undefined;
    let lifetimeTimer: NodeJS.Timeout | undefined;

    const stop = () => {
      if (closed) return;
      closed = true;
      clearInterval(pollTimer);
      clearTimeout(lifetimeTimer);
      request.off('close', stop);
      if (!response.writableEnded) response.end();
    };

    const poll = async () => {
      if (closed || polling) return;
      polling = true;
      try {
        const currentSession = await this.auth.authenticate(request);
        if (!currentSession) {
          writeSse(response, 'error', { error: { code: 'unauthenticated', message: '会话已失效' } });
          stop();
          return;
        }

        const persistedEvents = await this.agent.events(currentSession.actor, runId, cursor);
        if (persistedEvents.length === 0) {
          response.write(': keepalive\n\n');
          return;
        }

        for (const event of persistedEvents) {
          cursor = event.id;
          writeSse(response, 'event', { event }, event.id);
        }
        if (isTerminalEvent(persistedEvents)) stop();
      } catch (error) {
        const message = error instanceof DomainError ? error.message : '事件连接已关闭';
        const code = error instanceof DomainError ? error.code : 'event_stream_failed';
        writeSse(response, 'error', { error: { code, message } });
        stop();
      } finally {
        polling = false;
      }
    };

    request.on('close', stop);
    pollTimer = setInterval(() => { void poll(); }, SSE_POLL_MS);
    lifetimeTimer = setTimeout(stop, SSE_MAX_LIFETIME_MS);
    await poll();
  }
}

function parseCursor(header: string | string[] | undefined): number {
  const value = Array.isArray(header) ? header[0] : header;
  if (!value || !/^(0|[1-9]\d*)$/.test(value)) return 0;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : 0;
}

function writeSse(response: Response, name: 'snapshot' | 'event' | 'error', payload: object, id?: number): void {
  if (id !== undefined) response.write(`id: ${id}\n`);
  response.write(`event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`);
}

function isTerminalEvent(events: RunEventView[]): boolean {
  const last = events.at(-1);
  return last?.type === 'completed' || last?.type === 'failed' || last?.type === 'cancelled';
}

function attachmentDisposition(filename: string): string {
  const fallback = filename.replace(/[^\x20-\x7e]|[\\"]/g, '_').slice(0, 150);
  const encoded = encodeURIComponent(filename).replace(/[!'()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
