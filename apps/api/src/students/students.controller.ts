import {
  BadRequestException, Controller, Get, Head, Header, Inject, Param, ParseUUIDPipe, Query, Req,
} from '@nestjs/common';
import {
  ApiBadRequestResponse, ApiBearerAuth, ApiForbiddenResponse, ApiNotFoundResponse, ApiOkResponse,
  ApiParam, ApiQuery, ApiTags, ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { AuthenticatedRequest } from '../auth/access-token.guard.js';
import { StudentsService, type StudentCard, type StudentDirectory } from './students.service.js';

@ApiTags('Students')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'An active session is required.' })
@ApiForbiddenResponse({ description: 'The current roles or relationships do not grant access.' })
@Controller('students')
export class StudentsController {
  constructor(
    @Inject(StudentsService) private readonly students: Pick<StudentsService, 'assertAccess' | 'list' | 'get'>,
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
    type: 'object', required: ['id', 'fullName', 'status', 'parents', 'tutors', 'groupTutors', 'groups', 'addableGroups', 'canManageRelationships'],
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
    },
  } })
  @ApiBadRequestResponse({ description: 'Invalid pupil ID.' })
  @ApiNotFoundResponse({ description: 'Pupil card not found.' })
  get(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<StudentCard> {
    return this.students.get(request.auth.userId, id);
  }
}

function namedSchema(field: 'fullName' | 'name') {
  return {
    type: 'object', required: ['id', field],
    properties: { id: { type: 'string', format: 'uuid' }, [field]: { type: 'string' } },
  };
}

function summarySchema() {
  const account = namedSchema('fullName');
  return {
    ...account, required: [...account.required, 'status'],
    properties: { ...account.properties, status: { type: 'string', enum: ['active', 'archived'] } },
  };
}
