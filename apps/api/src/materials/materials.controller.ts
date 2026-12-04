import {
  applyDecorators, BadRequestException, Controller, Headers, Inject, Param, ParseUUIDPipe, Post, Req, Res,
  PayloadTooLargeException, UnsupportedMediaTypeException,
} from '@nestjs/common';
import {
  ApiBadRequestResponse, ApiBearerAuth, ApiBody, ApiConsumes, ApiCreatedResponse, ApiForbiddenResponse, ApiHeader,
  ApiNotFoundResponse, ApiPayloadTooLargeResponse, ApiTags, ApiUnauthorizedResponse, ApiUnsupportedMediaTypeResponse,
} from '@nestjs/swagger';
import type { Response } from 'express';
import type { AuthenticatedRequest } from '../auth/access-token.guard.js';
import { MaterialUploads } from './material-uploads.service.js';
import type { PublishedMaterialVersion } from './material-library.service.js';

@ApiTags('Materials')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'An active session is required.' })
@Controller('materials')
export class MaterialsController {
  constructor(@Inject(MaterialUploads) private readonly uploads: Pick<MaterialUploads, 'publish'>) {}

  /** Uploads the file for a new material and publishes its first version. */
  @Post('files')
  @UploadContract()
  @ApiHeader({ name: 'X-Material-Title', required: true, description: 'Percent-encoded UTF-8 material title.' })
  create(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) response: Response,
    @Headers('x-material-title') title: string | undefined,
  ): Promise<PublishedMaterialVersion> {
    return this.upload(request, response, { title: decodeHeader(title, 'X-Material-Title') });
  }

  /** Uploads and publishes a new file version of an existing material. */
  @Post(':id/versions/files')
  @UploadContract()
  @ApiForbiddenResponse({ description: 'The current account cannot edit this material.' })
  @ApiNotFoundResponse({ description: 'Material not found.' })
  append(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) response: Response,
    @Param('id', ParseUUIDPipe) materialId: string,
  ): Promise<PublishedMaterialVersion> {
    return this.upload(request, response, { materialId });
  }

  private async upload(
    request: AuthenticatedRequest, response: Response, target: { title: string } | { materialId: string },
  ): Promise<PublishedMaterialVersion> {
    if (request.get('content-type')?.toLowerCase() !== 'application/octet-stream' ||
        (request.get('content-encoding') ?? 'identity').toLowerCase() !== 'identity') {
      throw new UnsupportedMediaTypeException('Передайте файл как application/octet-stream без сжатия HTTP');
    }
    const name = decodeHeader(request.get('x-file-name'), 'X-File-Name');
    if (name.includes('/') || name.includes('\\')) throw new BadRequestException('Некорректное имя файла');

    const abort = new AbortController();
    const onClose = () => abort.abort();
    response.once('close', onClose);
    if (response.destroyed) onClose();
    try {
      return await this.uploads.publish(request.auth.userId, target, {
        name, type: request.get('x-file-type')?.trim().toLowerCase() ?? '',
        content: request.iterator({ destroyOnReturn: false }),
        signal: abort.signal,
      });
    } catch (error) {
      if (error instanceof PayloadTooLargeException && !request.complete) response.setHeader('Connection', 'close');
      throw error;
    } finally {
      response.off('close', onClose);
    }
  }
}

function decodeHeader(header: string | undefined, name: string): string {
  let value: string;
  try {
    value = decodeURIComponent(header ?? '').trim();
  } catch {
    throw new BadRequestException(`Некорректный заголовок ${name}`);
  }
  if (!value || value.length > 255 || /\p{Cc}/u.test(value)) {
    throw new BadRequestException(`Некорректный заголовок ${name}`);
  }
  return value;
}

function UploadContract() {
  return applyDecorators(
    ApiConsumes('application/octet-stream'),
    ApiBody({ required: true, schema: { type: 'string', format: 'binary' } }),
    ApiHeader({ name: 'X-File-Name', required: true, description: 'Percent-encoded UTF-8 filename.' }),
    ApiHeader({ name: 'X-File-Type', required: true, description: 'Declared media type of the file.' }),
    ApiBadRequestResponse({ description: 'Invalid metadata or material ID.' }),
    ApiPayloadTooLargeResponse({ description: 'The file exceeds the configured byte limit.' }),
    ApiUnsupportedMediaTypeResponse({ description: 'Unsupported type, extension or file signature.' }),
    ApiCreatedResponse({ schema: {
      type: 'object', required: ['materialId', 'versionId', 'versionNumber'],
      properties: {
        materialId: { type: 'string', format: 'uuid' },
        versionId: { type: 'string', format: 'uuid' },
        versionNumber: { type: 'integer', minimum: 1 },
      },
    } }),
  );
}
