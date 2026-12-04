import {
  BadRequestException, Body, Controller, Get, Head, Header, HttpCode, Inject, Param, ParseEnumPipe, ParseUUIDPipe, Post, Query, Req,
} from '@nestjs/common';
import {
  ApiBadRequestResponse, ApiBearerAuth, ApiBody, ApiConflictResponse, ApiForbiddenResponse, ApiNoContentResponse, ApiNotFoundResponse, ApiOkResponse,
  ApiParam, ApiQuery, ApiTags, ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { AuthenticatedRequest } from '../auth/access-token.guard.js';
import { namedSchema } from '../openapi.js';
import { StudentsService, type StudentCard, type StudentDirectory } from './students.service.js';
import { StudentEducationService, type EducationCommand, type EducationPreview } from './student-education.service.js';

@ApiTags('Students')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'An active session is required.' })
@ApiForbiddenResponse({ description: 'The current roles or relationships do not grant access.' })
@Controller('students')
export class StudentsController {
  constructor(
    @Inject(StudentsService) private readonly students: Pick<StudentsService, 'assertAccess' | 'list' | 'get'>,
    @Inject(StudentEducationService) private readonly education: Pick<StudentEducationService, 'preview' | 'confirm'>,
  ) {}

  /** Checks whether the session can open the pupil directory. */
  @Head()
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ description: 'The current user can open the pupil directory.' })
  async checkAccess(@Req() request: AuthenticatedRequest): Promise<void> {
    await this.students.assertAccess(request.auth.userId);
  }

  /** Searches the pupil directory within the requester's scope. */
  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiQuery({ name: 'q', required: false, description: 'Case-insensitive substring of the pupil name.' })
  @ApiQuery({ name: 'status', required: false, enum: ['active', 'archived', 'all'] })
  @ApiQuery({ name: 'groupId', required: false, schema: { type: 'string', format: 'uuid' } })
  @ApiOkResponse({ schema: {
    type: 'object', required: ['students', 'groups'],
    properties: {
      students: { type: 'array', items: summarySchema() },
      groups: { type: 'array', items: namedSchema('name') },
    },
  } })
  @ApiBadRequestResponse({ description: 'Invalid search filters.' })
  list(
    @Req() request: AuthenticatedRequest,
    @Query('q') q: unknown,
    @Query('status') status: unknown = 'active',
    @Query('groupId', new ParseUUIDPipe({ optional: true })) groupId?: string,
  ): Promise<StudentDirectory> {
    if (q !== undefined && (typeof q !== 'string' || q.length > 255 || q.includes('\0'))) {
      throw new BadRequestException('Некорректный поиск');
    }
    if (status !== 'active' && status !== 'archived' && status !== 'all') throw new BadRequestException('Некорректный учебный статус');
    return this.students.list(request.auth.userId, { q: q?.trim() ?? '', status, groupId });
  }

  /** Reads a pupil card by ID. */
  @Get(':id')
  @Header('Cache-Control', 'no-store')
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ schema: {
    type: 'object', required: ['id', 'fullName', 'status', 'parents', 'tutors', 'groupTutors', 'groups', 'addableGroups', 'canManageRelationships', 'canFinishEducation'],
    properties: {
      ...summarySchema().properties,
      parents: { type: 'array', items: namedSchema('fullName') },
      tutors: { type: 'array', items: namedSchema('fullName') },
      groupTutors: { type: 'array', items: {
        type: 'object', required: ['id', 'fullName', 'groups'],
        properties: { ...namedSchema('fullName').properties, groups: { type: 'array', items: namedSchema('name') } },
      } },
      groups: { type: 'array', items: namedSchema('name') },
      addableGroups: { type: 'array', items: namedSchema('name') },
      canManageRelationships: { type: 'boolean' },
      canFinishEducation: { type: 'boolean' },
    },
  } })
  @ApiBadRequestResponse({ description: 'Invalid pupil ID.' })
  @ApiNotFoundResponse({ description: 'Pupil card not found.' })
  get(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<StudentCard> {
    return this.students.get(request.auth.userId, id);
  }

  /** Shows the links and group memberships affected by a proposed education operation. */
  @Post(':id/:operation/preview')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiParam({ name: 'operation', enum: ['finish', 'archive', 'transfer'] })
  @ApiBody({ schema: educationBodySchema(false) })
  @ApiOkResponse({ schema: {
    type: 'object', required: ['sourceTutor', 'targetTutor', 'alreadyLinked', 'groups', 'revision'],
    properties: {
      sourceTutor: { ...namedSchema('fullName'), nullable: true },
      targetTutor: { ...namedSchema('fullName'), nullable: true },
      alreadyLinked: { type: 'boolean', description: 'Whether the recipient already has a direct link.' },
      groups: { type: 'array', items: {
        type: 'object', required: ['id', 'name', 'tutors', 'students', 'effect'],
        properties: {
          ...namedSchema('name').properties,
          tutors: { type: 'array', items: namedSchema('fullName') },
          students: { type: 'array', items: namedSchema('fullName'), description: 'Active roster for the archive operation.' },
          effect: { type: 'string', enum: ['leave', 'keep', 'hide-from-roster'] },
        },
      } },
      revision: { type: 'string', pattern: '^[a-f0-9]{64}$', description: 'Opaque revision required for confirmation.' },
    },
  } })
  @ApiBadRequestResponse({ description: 'Invalid education operation or ineligible recipient.' })
  @ApiNotFoundResponse({ description: 'Pupil card not found.' })
  @ApiConflictResponse({ description: 'The card is archived or the source link was removed.' })
  previewEducation(
    @Req() request: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('operation', new ParseEnumPipe({ finish: 'finish', archive: 'archive', transfer: 'transfer' })) operation: EducationCommand['operation'],
    @Body() body: unknown,
  ): Promise<EducationPreview> {
    const { command } = educationInput(operation, body);
    return this.education.preview(request.auth.userId, id.toLowerCase(), command);
  }

  /** Applies a previously previewed education operation if the relevant state still matches. */
  @Post(':id/:operation')
  @HttpCode(204)
  @ApiParam({ name: 'operation', enum: ['finish', 'archive', 'transfer'] })
  @ApiBody({ schema: educationBodySchema(true) })
  @ApiNoContentResponse()
  @ApiBadRequestResponse({ description: 'Invalid education operation, revision or recipient.' })
  @ApiNotFoundResponse({ description: 'Pupil card not found.' })
  @ApiConflictResponse({ description: 'The state changed since the preview or the operation was already applied.' })
  confirmEducation(
    @Req() request: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('operation', new ParseEnumPipe({ finish: 'finish', archive: 'archive', transfer: 'transfer' })) operation: EducationCommand['operation'],
    @Body() body: unknown,
  ): Promise<void> {
    const { command, revision } = educationInput(operation, body);
    if (typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision)) {
      throw new BadRequestException('Сначала получите предварительный просмотр');
    }
    return this.education.confirm(request.auth.userId, id.toLowerCase(), command, revision);
  }
}

function educationInput(operation: EducationCommand['operation'], body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequestException('Некорректные данные операции');
  const { sourceTutorId, targetTutorId, revision } = body as Record<string, unknown>;
  if (operation !== 'transfer') return { command: { operation }, revision };
  if (!isUuid(sourceTutorId) || !isUuid(targetTutorId)) throw new BadRequestException('Укажите обоих репетиторов');
  return { command: { operation, sourceTutorId: sourceTutorId.toLowerCase(), targetTutorId: targetTutorId.toLowerCase() }, revision };
}

function educationBodySchema(confirm: boolean) {
  const transfer = {
    sourceTutorId: { type: 'string', format: 'uuid', description: 'Required for transfer.' },
    targetTutorId: { type: 'string', format: 'uuid', description: 'Required for transfer.' },
  };
  return {
    type: 'object',
    required: confirm ? ['revision'] : [],
    properties: confirm ? { ...transfer, revision: { type: 'string', pattern: '^[a-f0-9]{64}$' } } : transfer,
  };
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
}

function summarySchema() {
  const account = namedSchema('fullName');
  return {
    ...account, required: [...account.required, 'status'],
    properties: { ...account.properties, status: { type: 'string', enum: ['active', 'archived'] } },
  };
}
