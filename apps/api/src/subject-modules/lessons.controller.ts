import {
  applyDecorators, BadRequestException, Body, Controller, Get, Header, HttpCode, Inject, Param, ParseUUIDPipe, Patch,
  Post, Put, Req, StreamableFile, UploadedFiles, UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedRequest } from '../auth/access-token.guard.js';
import { ModuleLessons, type FileChanges } from './lessons.service.js';

interface Upload { originalname: string; buffer: Buffer }

@ApiTags('Module lessons')
@ApiBearerAuth()
@Controller('modules/:moduleId/lessons')
export class LessonsController {
  constructor(@Inject(ModuleLessons) private readonly lessons: Pick<ModuleLessons, 'list' | 'get' | 'create' | 'update' | 'submit' | 'grade' | 'download'>) {}

  /** Lists lessons visible to the current account. */
  @Get()
  @Header('Cache-Control', 'no-store')
  list(@Req() request: AuthenticatedRequest, @Param('moduleId', ParseUUIDPipe) moduleId: string) {
    return this.lessons.list(request.auth.userId, moduleId);
  }

  /** Reads the requested lesson and the submissions visible to the account. */
  @Get(':lessonId')
  @Header('Cache-Control', 'no-store')
  get(@Req() request: AuthenticatedRequest, @Param('moduleId', ParseUUIDPipe) moduleId: string,
    @Param('lessonId', ParseUUIDPipe) lessonId: string) {
    return this.lessons.get(request.auth.userId, moduleId, lessonId);
  }

  /** Creates a lesson with optional reference files. */
  @Post()
  @LessonUpload({ title: { type: 'string' }, description: { type: 'string' }, deadline: { type: 'string', format: 'date-time' } }, ['title'])
  create(@Req() request: AuthenticatedRequest, @Param('moduleId', ParseUUIDPipe) moduleId: string,
    @Body() body: Record<string, unknown>, @UploadedFiles() uploads: Upload[] = []) {
    return this.lessons.create(request.auth.userId, moduleId, lessonInput(body, uploads));
  }

  /** Changes lesson metadata and reference files. */
  @Patch(':lessonId')
  @HttpCode(204)
  @LessonUpload({ title: { type: 'string' }, description: { type: 'string' }, deadline: { type: 'string', format: 'date-time' } }, ['title'])
  update(@Req() request: AuthenticatedRequest, @Param('moduleId', ParseUUIDPipe) moduleId: string,
    @Param('lessonId', ParseUUIDPipe) lessonId: string, @Body() body: Record<string, unknown>, @UploadedFiles() uploads: Upload[] = []) {
    return this.lessons.update(request.auth.userId, moduleId, lessonId, lessonInput(body, uploads));
  }

  /** Submits or revises the current pupil's homework. */
  @Put(':lessonId/submission')
  @HttpCode(204)
  @LessonUpload({ answer: { type: 'string' } })
  submit(@Req() request: AuthenticatedRequest, @Param('moduleId', ParseUUIDPipe) moduleId: string,
    @Param('lessonId', ParseUUIDPipe) lessonId: string, @Body() body: Record<string, unknown>, @UploadedFiles() uploads: Upload[] = []) {
    return this.lessons.submit(request.auth.userId, moduleId, lessonId, {
      answer: text(body?.answer, 40000), ...fileChanges(body, uploads),
    });
  }

  /** Sets or clears the score and its optional comment for the visible revision. */
  @Put(':lessonId/submissions/:submissionId/grade')
  @HttpCode(204)
  @ApiBody({ schema: { type: 'object', required: ['score', 'revision'],
    properties: {
      score: { type: 'integer', minimum: 0, maximum: 10, nullable: true },
      revision: { type: 'integer', minimum: 1 },
      comment: { type: 'string', maxLength: 1000, nullable: true },
    } } })
  grade(@Req() request: AuthenticatedRequest, @Param('moduleId', ParseUUIDPipe) moduleId: string,
    @Param('lessonId', ParseUUIDPipe) lessonId: string, @Param('submissionId', ParseUUIDPipe) submissionId: string,
    @Body() body: { score?: unknown; revision?: unknown; comment?: unknown }) {
    const { score, revision, comment } = body ?? {};
    if ((score !== null && (typeof score !== 'number' || !Number.isInteger(score) || score < 0 || score > 10)) ||
        typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1) {
      throw new BadRequestException('Укажите целую оценку от 0 до 10 и версию работы');
    }
    if (comment != null && (typeof comment !== 'string' || comment.length > 1000 || comment.includes('\0'))) {
      throw new BadRequestException('Комментарий может содержать не более 1000 символов');
    }
    return this.lessons.grade(request.auth.userId, moduleId, lessonId, submissionId, {
      score, revision, comment: typeof comment === 'string' ? comment.trim() || null : comment,
    });
  }

  /** Downloads a lesson or homework attachment for an authorized viewer. */
  @Get(':lessonId/files/:fileId')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async download(@Req() request: AuthenticatedRequest, @Param('moduleId', ParseUUIDPipe) moduleId: string,
    @Param('lessonId', ParseUUIDPipe) lessonId: string, @Param('fileId', ParseUUIDPipe) fileId: string): Promise<StreamableFile> {
    const { name, bytes } = await this.lessons.download(request.auth.userId, moduleId, lessonId, fileId);
    const encoded = encodeURIComponent(name).replace(/[!'()*]/g, character => '%' + character.charCodeAt(0).toString(16));
    return new StreamableFile(bytes, { type: 'application/octet-stream', disposition: `attachment; filename*=UTF-8''${encoded}` });
  }
}

function LessonUpload(fields: Record<string, { type: string; format?: string }>, required: string[] = []) {
  return applyDecorators(
    UseInterceptors(FilesInterceptor('files', 5, { limits: { fileSize: 10 * 1024 * 1024, fields: 6, fieldSize: 256 * 1024 } })),
    ApiConsumes('multipart/form-data'),
    ApiBody({ schema: { type: 'object', required, properties: {
      ...fields, files: { type: 'array', maxItems: 5, items: { type: 'string', format: 'binary' } },
      removeFileIds: { type: 'string', description: 'JSON array of existing attachment UUIDs.' },
      fileNames: { type: 'string', description: 'Optional JSON array of UTF-8 filenames in upload order.' },
    } } }),
  );
}

function lessonInput(body: Record<string, unknown> | undefined, uploads: Upload[]) {
  const title = text(body?.title, 255).trim();
  if (!title || /\p{Cc}/u.test(title)) throw new BadRequestException('Укажите название урока');
  const rawDeadline = text(body?.deadline, 35);
  const deadline = rawDeadline ? new Date(rawDeadline) : null;
  if (deadline && (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(rawDeadline) ||
      Number.isNaN(deadline.getTime()) || Number(rawDeadline.slice(0, 4)) < 1000)) {
    throw new BadRequestException('Укажите дату и время дедлайна с часовым поясом');
  }
  return { title, description: text(body?.description, 40000), deadline, ...fileChanges(body, uploads) };
}

function text(value: unknown, limit: number): string {
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.length > limit || value.includes('\0')) {
    throw new BadRequestException('Проверьте длину и формат текстовых полей');
  }
  return value;
}

function stringList(value: unknown): string[] {
  if (value === undefined) return [];
  try {
    const parsed: unknown = JSON.parse(text(value, 2000));
    if (Array.isArray(parsed) && parsed.length <= 5 && parsed.every(item => typeof item === 'string')) return parsed;
  } catch {
    throw new BadRequestException('Некорректный список файлов');
  }
  throw new BadRequestException('Некорректный список файлов');
}

function fileChanges(body: Record<string, unknown> | undefined, uploads: Upload[]): FileChanges {
  const removeFileIds = stringList(body?.removeFileIds);
  const fileNames = stringList(body?.fileNames);
  if (removeFileIds.some(id => !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) ||
      (fileNames.length > 0 && fileNames.length !== uploads.length)) throw new BadRequestException('Некорректный список файлов');
  const files = uploads.map(({ originalname, buffer }, index) => {
    const name = (fileNames[index] ?? originalname).trim();
    if (!name || name.length > 255 || /[/\\\p{Cc}\p{Cs}]/u.test(name) || !buffer.length) {
      throw new BadRequestException('Некорректное имя или пустой файл');
    }
    return { name, bytes: buffer };
  });
  return { files, removeFileIds };
}
