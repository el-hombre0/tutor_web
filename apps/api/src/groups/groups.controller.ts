import {
  BadRequestException, Body, Controller, Delete, Get, Head, Header, HttpCode, Inject, Param, ParseUUIDPipe,
  Patch, Post, Req,
} from '@nestjs/common';
import {
  ApiBadRequestResponse, ApiBearerAuth, ApiBody, ApiCreatedResponse, ApiForbiddenResponse, ApiNoContentResponse,
  ApiNotFoundResponse, ApiOkResponse, ApiTags, ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { AuthenticatedRequest } from '../auth/access-token.guard.js';
import { namedSchema } from '../openapi.js';
import { GroupsService, type GroupCard, type GroupDirectory, type GroupSummary } from './groups.service.js';

@ApiTags('Groups')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'An active session is required.' })
@ApiForbiddenResponse({ description: 'The current roles or relationships do not grant access.' })
@Controller('classes')
export class GroupsController {
  constructor(@Inject(GroupsService) private readonly groups: Pick<GroupsService, 'assertAccess' | 'list' | 'get' | 'create' | 'rename' | 'remove'>) {}

  /** Checks whether the session can open the group directory. */
  @Head()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ description: 'The current user can open the group directory.' })
  async checkAccess(@Req() request: AuthenticatedRequest): Promise<void> {
    await this.groups.assertAccess(request.auth.userId);
  }

  /** Lists groups visible to the current account. */
  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ schema: {
    type: 'object', required: ['groups', 'canCreate', 'canAssignTutors', 'tutorCandidates'],
    properties: {
      groups: { type: 'array', items: groupSchema() },
      canCreate: { type: 'boolean' },
      canAssignTutors: { type: 'boolean' },
      tutorCandidates: { type: 'array', items: namedSchema('fullName'), description: 'Eligible teachers for administrators.' },
    },
  } })
  list(@Req() request: AuthenticatedRequest): Promise<GroupDirectory> {
    return this.groups.list(request.auth.userId);
  }

  /** Reads the group card and any roster available to the current account. */
  @Get(':id')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ schema: {
    type: 'object', required: ['id', 'name', 'type', 'tutors', 'students', 'studentCandidates', 'canManage'],
    properties: {
      ...groupSchema().properties,
      tutors: { type: 'array', items: namedSchema('fullName') },
      students: { type: 'array', items: namedSchema('fullName'), description: 'Active roster for group managers.' },
      studentCandidates: { type: 'array', items: namedSchema('fullName'), description: 'Eligible pupils the caller can add.' },
      canManage: { type: 'boolean' },
    },
  } })
  @ApiNotFoundResponse({ description: 'Group not found.' })
  get(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<GroupCard> {
    return this.groups.get(request.auth.userId, id);
  }

  /** Creates a group and assigns its first teacher. */
  @Post()
  @ApiBody({ schema: {
    type: 'object', required: ['name'], additionalProperties: false,
    properties: {
      name: { type: 'string', minLength: 1, maxLength: 255 },
      tutorId: { type: 'string', format: 'uuid', description: 'Required for administrators without a tutor role. Tutors can assign themselves.' },
    },
  } })
  @ApiCreatedResponse({ description: 'The created group.', schema: groupSchema() })
  @ApiBadRequestResponse({ description: 'Invalid group name or teacher.' })
  @ApiNotFoundResponse({ description: 'Teacher not found.' })
  create(
    @Req() request: AuthenticatedRequest,
    @Body() body: unknown,
    @Body('tutorId', new ParseUUIDPipe({ optional: true })) tutorId?: string,
  ): Promise<GroupSummary> {
    return this.groups.create(request.auth.userId, groupName(body, true), tutorId);
  }

  /** Changes the name of a group the current account manages. */
  @Patch(':id')
  @HttpCode(204)
  @ApiBody({ schema: {
    type: 'object', required: ['name'], additionalProperties: false, properties: { name: { type: 'string', minLength: 1, maxLength: 255 } },
  } })
  @ApiNoContentResponse()
  @ApiBadRequestResponse({ description: 'Invalid group ID or name.' })
  @ApiNotFoundResponse({ description: 'Group not found.' })
  rename(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<void> {
    return this.groups.rename(request.auth.userId, id, groupName(body));
  }

  /** Deletes a group the current account manages. */
  @Delete(':id')
  @HttpCode(204)
  @ApiNoContentResponse()
  @ApiBadRequestResponse({ description: 'Individual groups are detached via the module API.' })
  @ApiNotFoundResponse({ description: 'Group not found.' })
  remove(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.groups.remove(request.auth.userId, id);
  }
}

function groupSchema() {
  const schema = namedSchema('name');
  return {
    ...schema, required: [...schema.required, 'type'],
    properties: { ...schema.properties, type: { type: 'string', enum: ['regular', 'individual'] } },
  };
}

function groupName(body: unknown, allowTutor = false): string {
  if (!body || typeof body !== 'object' ||
    Object.keys(body).some((key) => key !== 'name' && !(allowTutor && key === 'tutorId'))) {
    throw new BadRequestException('Некорректные данные группы');
  }
  const { name, tutorId } = body as Record<string, unknown>;
  if (tutorId !== undefined && typeof tutorId !== 'string') throw new BadRequestException('Некорректный преподаватель');
  const trimmed = typeof name === 'string' ? name.trim() : '';
  if (!trimmed || trimmed.length > 255 || trimmed.includes('\0')) throw new BadRequestException('Укажите название группы');
  return trimmed;
}
