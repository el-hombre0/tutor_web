import { BadRequestException, Body, Controller, Delete, Get, Head, Header, HttpCode, Inject, Param, ParseEnumPipe, ParseUUIDPipe, Patch, Post, Put, Req } from '@nestjs/common';
import { ApiBadRequestResponse, ApiBearerAuth, ApiBody, ApiConflictResponse, ApiCreatedResponse, ApiForbiddenResponse, ApiNoContentResponse, ApiNotFoundResponse, ApiOkResponse, ApiParam, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import type { AuthenticatedRequest } from '../auth/access-token.guard.js';
import { namedSchema } from '../openapi.js';
import { SubjectModules, type ModuleCard, type ModuleCreationOptions, type ModuleDetails, type ModuleParticipants, type ModuleRoster, type NewModule, type ParticipantType, type StudentModuleSummary } from './subject-modules.service.js';

@ApiTags('Subject modules')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'An active session is required.' })
@ApiForbiddenResponse({ description: 'Current roles and relationships do not grant access.' })
@Controller()
export class SubjectModulesController {
  constructor(
    @Inject(SubjectModules) private readonly modules: Pick<SubjectModules,
      'requireTechnicalLookup' | 'listForStudent' | 'requireListAccess' | 'list' | 'creationOptions'
      | 'requireAction' | 'roster' | 'participants' | 'create' | 'update' | 'assignTeacher' | 'setParticipant' | 'replaceParticipant'>,
  ) {}

  /** Checks the technical lookup independently of the pupil directory. */
  @Head('students/modules/access')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ description: 'The current account can open the technical lookup.' })
  checkTechnicalLookup(@Req() request: AuthenticatedRequest): Promise<void> {
    return this.modules.requireTechnicalLookup(request.auth.userId);
  }

  /** Lists the module summaries permitted in this student's profile. */
  @Get('students/:id/modules')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ schema: { type: 'array', items: {
    ...summarySchema(), required: [...summarySchema().required, 'canOpen'],
    properties: { ...summarySchema().properties, canOpen: { type: 'boolean' } },
  } } })
  @ApiNotFoundResponse({ description: 'Student profile not found.' })
  listForStudent(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<StudentModuleSummary[]> {
    return this.modules.listForStudent(request.auth.userId, id);
  }

  /** Checks whether the session can open the module directory. */
  @Head('modules')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ description: 'The current account can open the module directory.' })
  async checkListAccess(@Req() request: AuthenticatedRequest): Promise<void> {
    await this.modules.requireListAccess(request.auth.userId);
  }

  /** Lists the modules available to the current account. */
  @Get('modules')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ schema: { type: 'array', items: detailsSchema() } })
  list(@Req() request: AuthenticatedRequest): Promise<ModuleDetails[]> {
    return this.modules.list(request.auth.userId);
  }

  /** Returns the current account's options for creating a module. */
  @Get('modules/creation-options')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ schema: {
    type: 'object', required: ['defaultTeacherId', 'canAssignTeacher', 'teachers'],
    properties: {
      defaultTeacherId: { type: 'string', format: 'uuid' },
      canAssignTeacher: { type: 'boolean' },
      teachers: { type: 'array', items: namedSchema('fullName') },
    },
  } })
  creationOptions(@Req() request: AuthenticatedRequest): Promise<ModuleCreationOptions> {
    return this.modules.creationOptions(request.auth.userId);
  }

  /** Reads a module using membership or module-management rights. */
  @Get('modules/:id')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ schema: {
    ...detailsSchema(), required: [...detailsSchema().required, 'groups', 'canEdit', 'showGroupmates'],
    properties: { ...detailsSchema().properties, canEdit: { type: 'boolean' }, showGroupmates: { type: 'boolean' }, groups: {
      type: 'array', description: 'Linked groups, visible to module managers.', items: {
        type: 'object', required: ['id', 'name', 'type'],
        properties: { ...namedSchema('name').properties, type: { type: 'string', enum: ['regular', 'individual'] } },
      },
    } },
  } })
  @ApiNotFoundResponse({ description: 'Module not found.' })
  get(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<ModuleCard> {
    return this.modules.requireAction(request.auth.userId, id, { type: 'open' });
  }

  /** Reads the participant names and the viewer's groupmates. */
  @Get('modules/:id/roster')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ schema: {
    type: 'object', required: ['participants', 'groupmates'],
    properties: {
      participants: { type: 'array', items: rosterNameSchema() },
      groupmates: { type: 'array', items: rosterNameSchema() },
    },
  } })
  @ApiNotFoundResponse({ description: 'Module not found.' })
  roster(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<ModuleRoster> {
    return this.modules.roster(request.auth.userId, id);
  }

  /** Lists the module's enrollment sources and eligible candidates. */
  @Get('modules/:id/participants')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ schema: {
    type: 'object', required: ['students', 'groups'],
    properties: { students: participantOptionsSchema(), groups: participantOptionsSchema() },
  } })
  @ApiNotFoundResponse({ description: 'Module not found.' })
  participants(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<ModuleParticipants> {
    return this.modules.participants(request.auth.userId, id);
  }

  /** Creates a module led by the actor or an eligible teacher selected by staff. */
  @Post('modules')
  @ApiBody({ schema: moduleBodySchema() })
  @ApiCreatedResponse({ schema: detailsSchema() })
  @ApiBadRequestResponse({ description: 'Invalid module data or ineligible teacher.' })
  async create(@Req() request: AuthenticatedRequest, @Body() body: unknown): Promise<ModuleDetails> {
    return this.modules.create(request.auth.userId, await parseModule(body));
  }

  /** Edits the module as its tutor creator or an administrator. */
  @Patch('modules/:id')
  @HttpCode(204)
  @ApiBody({ schema: moduleBodySchema() })
  @ApiNoContentResponse()
  @ApiBadRequestResponse({ description: 'Invalid module data or ineligible teacher.' })
  @ApiNotFoundResponse({ description: 'Module not found.' })
  async update(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<void> {
    await this.modules.update(request.auth.userId, id, await parseModule(body));
  }

  /** Changes the current teacher using staff privileges. */
  @Put('modules/:id/teacher/:teacherId')
  @HttpCode(204)
  @ApiNoContentResponse()
  @ApiNotFoundResponse({ description: 'Module not found.' })
  assignTeacher(
    @Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string,
    @Param('teacherId', ParseUUIDPipe) teacherId: string,
  ): Promise<void> {
    return this.modules.assignTeacher(request.auth.userId, id, teacherId);
  }

  /** Links a group or individual student within the actor's current scope. */
  @Put('modules/:id/:participants/:participantId')
  @HttpCode(204)
  @ApiParam({ name: 'participants', enum: ['groups', 'students'] })
  @ApiNoContentResponse()
  @ApiNotFoundResponse({ description: 'Module or eligible participant not found.' })
  addParticipant(
    @Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string,
    @Param('participants', new ParseEnumPipe({ groups: 'groups', students: 'students' })) target: ParticipantType,
    @Param('participantId', ParseUUIDPipe) participantId: string,
  ): Promise<void> {
    return this.modules.setParticipant(request.auth.userId, id, target, participantId, true);
  }

  /** Removes a group or an individual enrollment source from the module. */
  @Delete('modules/:id/:participants/:participantId')
  @HttpCode(204)
  @ApiParam({ name: 'participants', enum: ['groups', 'students'] })
  @ApiNoContentResponse()
  @ApiNotFoundResponse({ description: 'Module not found.' })
  removeParticipant(
    @Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string,
    @Param('participants', new ParseEnumPipe({ groups: 'groups', students: 'students' })) target: ParticipantType,
    @Param('participantId', ParseUUIDPipe) participantId: string,
  ): Promise<void> {
    return this.modules.setParticipant(request.auth.userId, id, target, participantId, false);
  }

  /** Replaces a single enrollment source with another source of the same kind. */
  @Patch('modules/:id/:participants/:participantId')
  @HttpCode(204)
  @ApiParam({ name: 'participants', enum: ['groups', 'students'] })
  @ApiBody({ schema: {
    type: 'object', required: ['replacementId'],
    properties: { replacementId: { type: 'string', format: 'uuid' } },
  } })
  @ApiNoContentResponse()
  @ApiBadRequestResponse({ description: 'Invalid replacement.' })
  @ApiNotFoundResponse({ description: 'Module or eligible replacement not found.' })
  @ApiConflictResponse({ description: 'The current link changed or the replacement is already linked.' })
  replaceParticipant(
    @Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string,
    @Param('participants', new ParseEnumPipe({ groups: 'groups', students: 'students' })) target: ParticipantType,
    @Param('participantId', ParseUUIDPipe) participantId: string,
    @Body('replacementId', ParseUUIDPipe) replacementId: string,
  ): Promise<void> {
    return this.modules.replaceParticipant(request.auth.userId, id, target, participantId, replacementId);
  }
}

async function parseModule(input: unknown): Promise<NewModule> {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(key => !['subject', 'period', 'semester', 'year', 'teacherId'].includes(key))) {
    throw new BadRequestException('Укажите предмет и учебный период');
  }
  const { subject, period, teacherId } = input as Record<string, unknown>;
  let { semester, year } = input as Record<string, unknown>;
  if (period !== undefined) {
    const match = typeof period === 'string' && /^([12]) семестр ([1-9][0-9]{3})$/.exec(period.trim());
    if (!match || semester !== undefined || year !== undefined) {
      throw new BadRequestException('Укажите семестр и год');
    }
    semester = Number(match[1]);
    year = Number(match[2]);
  }
  if ((semester !== 1 && semester !== 2) ||
      typeof year !== 'number' || !Number.isInteger(year) || year < 1000 || year > 9999) {
    throw new BadRequestException('Укажите семестр и год');
  }
  return {
    subject: moduleLabel(subject), semester, year,
    teacherId: teacherId === undefined ? undefined :
      (await new ParseUUIDPipe().transform(teacherId as string, { type: 'body' }))?.toLowerCase(),
  };
}

function moduleLabel(input: unknown): string {
  const value = typeof input === 'string' ? input.trim() : '';
  if (!value || value.length > 255 || /\p{Cc}/u.test(value)) throw new BadRequestException('Укажите предмет и учебный период');
  return value;
}

function summarySchema() {
  return {
    type: 'object', required: ['id', 'subject', 'period', 'teacher'],
    properties: { id: { type: 'string', format: 'uuid' }, subject: { type: 'string' },
      period: { type: 'string' }, teacher: namedSchema('fullName') },
  };
}

function moduleBodySchema() {
  return {
    type: 'object', additionalProperties: false, required: ['subject'],
    oneOf: [
      { required: ['semester', 'year'], not: { required: ['period'] } },
      { required: ['period'], not: { anyOf: [{ required: ['semester'] }, { required: ['year'] }] } },
    ],
    properties: {
      subject: { type: 'string', minLength: 1, maxLength: 255 },
      semester: { type: 'integer', enum: [1, 2] },
      year: { type: 'integer', minimum: 1000, maximum: 9999 },
      period: { type: 'string', pattern: '^[12] семестр [1-9][0-9]{3}$', deprecated: true },
      teacherId: { type: 'string', format: 'uuid' },
    },
  };
}

function detailsSchema() {
  const summary = summarySchema();
  return {
    ...summary, required: [...summary.required, 'semester', 'year', 'createdById'],
    properties: {
      ...summary.properties, semester: { type: 'integer', nullable: true },
      year: { type: 'integer', nullable: true }, createdById: { type: 'string', format: 'uuid', nullable: true },
    },
  };
}

function rosterNameSchema() {
  return { type: 'object', required: ['fullName'], properties: { fullName: { type: 'string' } } };
}

function participantOptionsSchema() {
  const entries = { type: 'array', items: namedSchema('name') };
  return { type: 'object', required: ['linked', 'candidates'], properties: { linked: entries, candidates: entries } };
}
