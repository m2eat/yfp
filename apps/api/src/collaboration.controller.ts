import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  StreamableFile,
} from '@nestjs/common';
import {
  createThreadCommentInputSchema,
  documentReferencePreviewQuerySchema,
  idSchema,
  paginationInputSchema,
  replyPaginationInputSchema,
  resourceRefSchema,
  type Actor,
} from '@yfp/contracts';
import { AuthService } from '@yfp/backend/auth';
import { CollaborationService } from '@yfp/backend/collaboration';
import { CommandBus } from '@yfp/backend/commands';
import type { Request, Response } from 'express';

@Controller()
export class CollaborationController {
  constructor(
    private readonly auth: AuthService,
    private readonly collaboration: CollaborationService,
    private readonly commands: CommandBus,
  ) {}

  private command<T>(request: Request, action: string, command: (actor: Actor) => Promise<T>): Promise<T> {
    const actor = this.auth.requireActor(request);
    return this.collaboration.withCommand(actor, action, () => command(actor));
  }

  @Get('collaboration/attachment-policy')
  attachmentPolicy(@Req() request: Request) {
    return this.collaboration.attachmentConfiguration(this.auth.requireActor(request));
  }

  @Get('collaboration/resources/:owner/:type/:contractVersion/:id/thread')
  getThread(
    @Req() request: Request,
    @Param() params: Record<string, unknown>,
    @Query('cursor') cursor: unknown,
    @Query('limit') limit: unknown,
    @Query('commentId') commentId: unknown,
  ) {
    return this.collaboration.getThread(
      this.auth.requireActor(request),
      resourceFromParams(params),
      paginationInputSchema.parse({
        cursor: typeof cursor === 'string' ? cursor : undefined,
        limit: limit ?? undefined,
        commentId: typeof commentId === 'string' ? commentId : undefined,
      }),
    );
  }

  @Get('collaboration/resources/:owner/:type/:contractVersion/:id/comments/:rootId/replies')
  getThreadReplies(
    @Req() request: Request,
    @Param() params: Record<string, unknown>,
    @Param('rootId') rootId: unknown,
    @Query('cursor') cursor: unknown,
    @Query('limit') limit: unknown,
    @Query('commentId') commentId: unknown,
  ) {
    return this.collaboration.getThreadReplies(
      this.auth.requireActor(request),
      resourceFromParams(params),
      idSchema.parse(rootId),
      replyPaginationInputSchema.parse({
        cursor: typeof cursor === 'string' ? cursor : undefined,
        limit: limit ?? undefined,
        commentId: typeof commentId === 'string' ? commentId : undefined,
      }),
    );
  }

  @Post('collaboration/resources/:owner/:type/:contractVersion/:id/comments')
  publishComment(@Req() request: Request, @Param() params: Record<string, unknown>, @Body() body: unknown) {
    const input = createThreadCommentInputSchema.parse(body);
    return this.command(request, 'collaboration.publishComment', async actor => (await this.commands.execute(actor, 'collaboration.publish_comment', {
      resource: resourceFromParams(params), content: input.content, parentId: input.parentId, idempotencyKey: input.idempotencyKey,
    }, { kind: 'ui' })).result);
  }

  @Put('comments/:commentId')
  updateComment(@Req() request: Request, @Param('commentId') commentId: unknown, @Body() body: unknown) {
    return this.command(request, 'collaboration.updateComment', actor => this.collaboration.updateComment(actor, idSchema.parse(commentId), body));
  }

  @Delete('comments/:commentId')
  @HttpCode(204)
  deleteComment(@Req() request: Request, @Param('commentId') commentId: unknown, @Body() body: unknown) {
    return this.command(request, 'collaboration.deleteComment', actor => this.collaboration.deleteComment(actor, idSchema.parse(commentId), body));
  }

  @Get('comments/:commentId/revisions')
  revisions(@Req() request: Request, @Param('commentId') commentId: unknown) {
    return this.collaboration.listRevisions(this.auth.requireActor(request), idSchema.parse(commentId));
  }

  @Put('collaboration/resources/:owner/:type/:contractVersion/:id/subscription')
  setSubscription(@Req() request: Request, @Param() params: Record<string, unknown>, @Body() body: unknown) {
    return this.command(request, 'collaboration.setSubscription', actor => this.collaboration.setSubscription(actor, resourceFromParams(params), body));
  }

  @Get('collaboration/resources/:owner/:type/:contractVersion/:id/forwardable-attachments')
  listForwardableAttachments(@Req() request: Request, @Param() params: Record<string, unknown>) {
    return this.collaboration.listForwardableAttachments(this.auth.requireActor(request), resourceFromParams(params));
  }

  @Post('collaboration/resources/:owner/:type/:contractVersion/:id/attachments')
  startAttachment(@Req() request: Request, @Param() params: Record<string, unknown>, @Body() body: unknown) {
    return this.command(request, 'collaboration.startAttachment', actor => this.collaboration.startAttachment(actor, resourceFromParams(params), body));
  }

  @Post('collaboration/attachments/adopt')
  @HttpCode(200)
  adoptContentAttachments(@Req() request: Request, @Body() body: unknown) {
    return this.command(request, 'collaboration.adoptContentAttachments', actor => this.collaboration.adoptContentAttachments(actor, body));
  }

  @Put('attachments/:attachmentId/content')
  uploadAttachment(@Req() request: Request, @Param('attachmentId') attachmentId: unknown) {
    return this.command(request, 'collaboration.uploadAttachment',
      actor => this.collaboration.uploadAttachment(actor, idSchema.parse(attachmentId), request as unknown as AsyncIterable<Buffer>));
  }

  @Delete('attachments/:attachmentId')
  @HttpCode(204)
  discardAttachment(@Req() request: Request, @Param('attachmentId') attachmentId: unknown) {
    return this.command(request, 'collaboration.discardAttachment',
      actor => this.collaboration.discardAttachment(actor, idSchema.parse(attachmentId)));
  }

  @Get('attachments/:attachmentId/download')
  async downloadAttachment(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Param('attachmentId') attachmentId: unknown,
  ) {
    const attachment = await this.collaboration.attachmentDownload(this.auth.requireActor(request), idSchema.parse(attachmentId), false);
    response.setHeader('Content-Disposition', contentDisposition('attachment', attachment.filename));
    response.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
    return new StreamableFile(attachment.body, { type: attachment.contentType });
  }

  @Get('attachments/:attachmentId/preview')
  async previewAttachment(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Param('attachmentId') attachmentId: unknown,
  ) {
    const attachment = await this.collaboration.attachmentDownload(this.auth.requireActor(request), idSchema.parse(attachmentId), true);
    response.setHeader('Content-Disposition', contentDisposition('inline', attachment.filename));
    response.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; img-src 'self' data: blob:");
    return new StreamableFile(attachment.body, { type: attachment.contentType });
  }

  @Get('collaboration/resources/:owner/:type/:contractVersion/:id/document-preview')
  documentPreview(@Req() request: Request, @Param() params: Record<string, unknown>, @Query() query: unknown) {
    return this.collaboration.documentReferencePreview(
      this.auth.requireActor(request),
      resourceFromParams(params),
      documentReferencePreviewQuerySchema.parse(query),
    );
  }

  @Post('collaboration/resources/:owner/:type/:contractVersion/:id/documents')
  createDocumentReference(@Req() request: Request, @Param() params: Record<string, unknown>, @Body() body: unknown) {
    return this.command(request, 'collaboration.createDocumentReference', actor => this.collaboration.createDocumentReference(actor, resourceFromParams(params), body));
  }

}

function resourceFromParams(params: Record<string, unknown>) {
  return resourceRefSchema.parse({
    owner: params.owner,
    type: params.type,
    contractVersion: Number(params.contractVersion),
    id: params.id,
  });
}

function contentDisposition(kind: 'attachment' | 'inline', filename: string): string {
  const fallback = filename.replace(/[^\x20-\x7e]|[\\"]/g, '_').slice(0, 150);
  const encoded = encodeURIComponent(filename).replace(/[!'()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${kind}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
