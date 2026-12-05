import {
  BadRequestException, Body, Controller, Delete, Get, Header, HttpCode, Inject, Param, ParseUUIDPipe, Post, Put,
  Query, Req, Res, StreamableFile,
} from '@nestjs/common';
import {
  ApiBadRequestResponse, ApiBearerAuth, ApiBody, ApiCreatedResponse, ApiForbiddenResponse, ApiNoContentResponse,
  ApiNotFoundResponse, ApiOkResponse, ApiParam, ApiQuery, ApiTags, ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Response } from 'express';
import type { AuthenticatedRequest } from '../auth/access-token.guard.js';
import type { MaterialGrant } from './material-access.js';
import {
  MaterialLibrary, type MaterialCard, type MaterialDownloadLink, type MaterialPage, type PublishedMaterialVersion,
} from './material-library.service.js';

@ApiTags('Materials')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'An active session is required.' })
@ApiBadRequestResponse({ description: 'Invalid input.' })
@Controller('materials')
export class MaterialLibraryController {
  constructor(
    @Inject(MaterialLibrary) private readonly library: Pick<MaterialLibrary, 'create' | 'list' | 'get' | 'downloadLink' | 'download' | 'grants' | 'setGrant'>,
  ) {}

  /** Creates a private material with a text version. */
  @Post()
  @ApiBody({ schema: {
    type: 'object', additionalProperties: false, required: ['title', 'body'],
    properties: { title: { type: 'string', minLength: 1, maxLength: 255 }, body: { type: 'string', minLength: 1 } },
  } })
  @ApiCreatedResponse({ schema: { type: 'object', required: ['materialId', 'versionId', 'versionNumber'], properties: {
    materialId: { type: 'string', format: 'uuid' }, versionId: { type: 'string', format: 'uuid' }, versionNumber: { type: 'integer', minimum: 1 },
  } } })
  create(@Req() request: AuthenticatedRequest, @Body() input: unknown): Promise<PublishedMaterialVersion> {
    if (!input || typeof input !== 'object' || Object.keys(input).some(key => key !== 'title' && key !== 'body')) {
      throw new BadRequestException('Укажите название и текст материала');
    }
    const { title, body } = input as Record<string, unknown>;
    const name = typeof title === 'string' ? title.trim() : '';
    if (!name || name.length > 255 || /\p{Cc}/u.test(name) ||
        typeof body !== 'string' || !body.trim() || body.includes('\0')) {
      throw new BadRequestException('Укажите корректные название и текст материала');
    }
    return this.library.create(request.auth.userId, name, body);
  }

  /** Pages visible materials and reports the total after access and search filters. */
  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiQuery({ name: 'q', required: false, schema: { type: 'string', maxLength: 255 } })
  @ApiQuery({ name: 'limit', required: false, schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } })
  @ApiQuery({ name: 'offset', required: false, schema: { type: 'integer', minimum: 0, default: 0 } })
  @ApiOkResponse({ schema: { type: 'object', required: ['materials', 'total'], properties: {
    materials: { type: 'array', items: { type: 'object', properties: summaryProperties() } },
    total: { type: 'integer', minimum: 0 },
  } } })
  list(
    @Req() request: AuthenticatedRequest, @Query('q') q: unknown, @Query('limit') limit: unknown, @Query('offset') offset: unknown,
  ): Promise<MaterialPage> {
    if (q !== undefined && (typeof q !== 'string' || q.length > 255 || q.includes('\0'))) {
      throw new BadRequestException('Некорректный поисковый запрос');
    }
    return this.library.list(request.auth.userId, q?.trim() ?? '', pageNumber(limit, 20, 1, 100),
      pageNumber(offset, 0, 0, Number.MAX_SAFE_INTEGER));
  }

  /** Returns the visible material's card and current version. */
  @Get(':id')
  @Header('Cache-Control', 'no-store')
  @ApiForbiddenResponse({ description: 'The current account cannot read this material.' })
  @ApiNotFoundResponse({ description: 'Material not found.' })
  @ApiOkResponse({ schema: { type: 'object', properties: {
    ...summaryProperties(), currentVersion: { type: 'object', properties: {
      id: { type: 'string', format: 'uuid' }, authorId: { type: 'string', format: 'uuid' },
      versionNumber: { type: 'integer' }, createdAt: { type: 'string', format: 'date-time' },
      body: { type: 'string', nullable: true },
      file: { type: 'object', nullable: true, properties: {
        name: { type: 'string' }, mediaType: { type: 'string' }, sizeBytes: { type: 'integer' },
      } },
    } },
  } } })
  get(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<MaterialCard> {
    return this.library.get(request.auth.userId, id);
  }

  /** Issues a signed URL for the current attachment. */
  @Get(':id/file/link')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ schema: downloadLinkSchema() })
  @ApiForbiddenResponse({ description: 'The current account cannot download this attachment.' })
  @ApiNotFoundResponse({ description: 'Material or attachment not found.' })
  downloadLink(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<MaterialDownloadLink> {
    return this.library.downloadLink(request.auth, id);
  }

  /** Issues a signed URL for an explicitly selected version. */
  @Get(':id/versions/:versionId/file/link')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ schema: downloadLinkSchema() })
  @ApiForbiddenResponse({ description: 'The current account cannot download this attachment.' })
  @ApiNotFoundResponse({ description: 'Material or attachment not found.' })
  versionDownloadLink(
    @Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string,
    @Param('versionId', ParseUUIDPipe) versionId: string,
  ): Promise<MaterialDownloadLink> {
    return this.library.downloadLink(request.auth, id, versionId);
  }

  /** Streams the signed version after checking the active session and current permission. */
  @Get(':id/versions/:versionId/file')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @ApiQuery({ name: 'expires', schema: { type: 'string', description: 'Signed expiry in Unix milliseconds.' } })
  @ApiQuery({ name: 'signature', schema: { type: 'string' } })
  @ApiOkResponse({ description: 'Binary attachment with its saved media type.' })
  @ApiForbiddenResponse({ description: 'Invalid or expired link, or missing download permission.' })
  @ApiNotFoundResponse({ description: 'Material or attachment not found.' })
  async download(
    @Req() request: AuthenticatedRequest, @Res({ passthrough: true }) response: Response,
    @Param('id', ParseUUIDPipe) id: string, @Param('versionId', ParseUUIDPipe) versionId: string,
    @Query('expires') expires: unknown, @Query('signature') signature: unknown,
  ): Promise<StreamableFile> {
    const file = await this.library.download(request.auth, id, versionId, expires, signature);
    response.attachment(file.name);
    response.setHeader('Content-Type', file.mediaType);
    return new StreamableFile(file.stream, { length: file.sizeBytes });
  }

  /** Lists the per-user and group grants for the owner. */
  @Get(':id/grants')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ schema: { type: 'array', items: { type: 'object', required: ['target', 'id', 'action'], properties: {
    target: { type: 'string', enum: ['user', 'group'] }, id: { type: 'string', format: 'uuid' },
    action: { type: 'string', enum: grantActions() },
  } } } })
  @ApiForbiddenResponse({ description: 'Only the owner can manage grants.' })
  @ApiNotFoundResponse({ description: 'Material not found.' })
  grants(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<MaterialGrant[]> {
    return this.library.grants(request.auth.userId, id);
  }

  /** Adds an independent action grant for a user or group. */
  @Put(':id/grants/:target/:granteeId/:action')
  @HttpCode(204)
  @ApiParam({ name: 'target', enum: ['user', 'group'] })
  @ApiParam({ name: 'action', enum: grantActions() })
  @ApiNoContentResponse()
  @ApiForbiddenResponse({ description: 'Only the owner can manage grants.' })
  @ApiNotFoundResponse({ description: 'Material or recipient not found.' })
  grant(
    @Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string,
    @Param('target') target: string, @Param('granteeId', ParseUUIDPipe) granteeId: string, @Param('action') action: string,
  ): Promise<void> {
    return this.library.setGrant(request.auth.userId, id, parseGrant(target, granteeId, action), true);
  }

  /** Removes only the named grant. */
  @Delete(':id/grants/:target/:granteeId/:action')
  @HttpCode(204)
  @ApiParam({ name: 'target', enum: ['user', 'group'] })
  @ApiParam({ name: 'action', enum: grantActions() })
  @ApiNoContentResponse()
  @ApiForbiddenResponse({ description: 'Only the owner can manage grants.' })
  @ApiNotFoundResponse({ description: 'Material not found.' })
  revoke(
    @Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string,
    @Param('target') target: string, @Param('granteeId', ParseUUIDPipe) granteeId: string, @Param('action') action: string,
  ): Promise<void> {
    return this.library.setGrant(request.auth.userId, id, parseGrant(target, granteeId, action), false);
  }
}

function downloadLinkSchema() {
  return { type: 'object', required: ['url', 'expiresAt'], properties: {
    url: { type: 'string', description: 'Download path relative to the API origin.' },
    expiresAt: { type: 'string', format: 'date-time' },
  } };
}

function pageNumber(value: unknown, fallback: number, min: number, max: number): number {
  if (value === undefined) return fallback;
  const number = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(number) || number < min || number > max) {
    throw new BadRequestException('Некорректные параметры пагинации');
  }
  return number;
}

function grantActions(): MaterialGrant['action'][] {
  return ['read', 'download', 'comment', 'edit', 'rollback'];
}

function parseGrant(target: string, id: string, requestedAction: string): MaterialGrant {
  const action = grantActions().find(grant => grant === requestedAction);
  if (!action || (target !== 'user' && target !== 'group')) {
    throw new BadRequestException('Недопустимый получатель или право');
  }
  return { target, id, action };
}

function summaryProperties() {
  return {
    id: { type: 'string', format: 'uuid' }, ownerId: { type: 'string', format: 'uuid' },
    title: { type: 'string' }, createdAt: { type: 'string', format: 'date-time' },
  };
}
