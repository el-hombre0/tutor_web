import { BadRequestException, Body, Controller, Delete, Get, Head, Header, HttpCode, Inject, Param, ParseEnumPipe, ParseUUIDPipe, Post, Put, Req } from '@nestjs/common';
import { ApiBadRequestResponse, ApiBearerAuth, ApiBody, ApiCreatedResponse, ApiForbiddenResponse, ApiNoContentResponse, ApiNotFoundResponse, ApiOkResponse, ApiParam, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import type { AuthenticatedRequest } from '../auth/access-token.guard.js';
import { namedSchema } from '../openapi.js';
import { SubjectModules, type ModuleRoster, type ModuleSummary, type NewModule, type ParticipantType } from './subject-modules.service.js';

@ApiTags('Subject modules')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'An active session is required.' })
@ApiForbiddenResponse({ description: 'Current roles and relationships do not grant access.' })
@Controller()
export class SubjectModulesController {
  constructor(
    @Inject(SubjectModules) private readonly modules: Pick<SubjectModules,
      'requireTechnicalLookup' | 'listForStudent' | 'requireAction' | 'roster' | 'create' | 'assignTeacher' | 'setParticipant'>,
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
  @ApiOkResponse({ schema: { type: 'array', items: summarySchema() } })
  @ApiNotFoundResponse({ description: 'Student profile not found.' })
  listForStudent(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<ModuleSummary[]> {
    return this.modules.listForStudent(request.auth.userId, id);
  }

  /** Reads a module using membership or module-management rights. */
  @Get('modules/:id')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ schema: summarySchema() })
  @ApiNotFoundResponse({ description: 'Module not found.' })
  get(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<ModuleSummary> {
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

  /** Creates a module led by the actor or an eligible teacher selected by staff. */
  @Post('modules')
  @ApiBody({ schema: {
    type: 'object', additionalProperties: false, required: ['subject', 'period'],
    properties: {
      subject: { type: 'string', minLength: 1, maxLength: 255 },
      period: { type: 'string', minLength: 1, maxLength: 255 },
      teacherId: { type: 'string', format: 'uuid' },
    },
  } })
  @ApiCreatedResponse({ schema: summarySchema() })
  @ApiBadRequestResponse({ description: 'Invalid module data or ineligible teacher.' })
  async create(@Req() request: AuthenticatedRequest, @Body() body: unknown): Promise<ModuleSummary> {
    return this.modules.create(request.auth.userId, await parseModule(body));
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
}

async function parseModule(input: unknown): Promise<NewModule> {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(key => key !== 'subject' && key !== 'period' && key !== 'teacherId')) {
    throw new BadRequestException('Укажите предмет и учебный период');
  }
  const { subject, period, teacherId } = input as Record<string, unknown>;
  return {
    subject: moduleLabel(subject), period: moduleLabel(period),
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

function rosterNameSchema() {
  return { type: 'object', required: ['fullName'], properties: { fullName: { type: 'string' } } };
}
