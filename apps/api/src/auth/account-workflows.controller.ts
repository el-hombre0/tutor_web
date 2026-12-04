import {
  Body, Controller, Delete, Get, Head, Header, HttpCode, Inject, Param, ParseEnumPipe, ParseUUIDPipe, Post, Put, Req, UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse, ApiBearerAuth, ApiBody, ApiConflictResponse, ApiCreatedResponse, ApiForbiddenResponse,
  ApiNoContentResponse, ApiNotFoundResponse, ApiOkResponse, ApiParam, ApiTags, ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { ThrottlerGuard } from '@nestjs/throttler';
import { Public, type AuthenticatedRequest } from './access-token.guard.js';
import { AccountWorkflows, type RegistrationRequest } from './account-workflows.js';
import { namedSchema } from '../openapi.js';

@ApiTags('Account workflows')
@Controller()
export class AccountWorkflowsController {
  constructor(@Inject(AccountWorkflows) private readonly workflows: Pick<AccountWorkflows,
    'assertRegistrationAccess' | 'listRegistrations' | 'reviewRegistration' | 'addRelationship' | 'removeRelationship' | 'setClassMember' | 'issueRecovery' | 'recoverPassword'>) {}

  /** Checks whether the session can open the registration queue. */
  @Head('registration-requests')
  @Header('Cache-Control', 'no-store')
  @ApiBearerAuth()
  @ApiOkResponse({ description: 'The current account can open the registration queue.' })
  async checkRegistrationAccess(@Req() request: AuthenticatedRequest): Promise<void> {
    await this.workflows.assertRegistrationAccess(request.auth.userId);
  }

  /** Lists the registration requests visible to the authenticated user. */
  @Get('registration-requests')
  @Header('Cache-Control', 'no-store')
  @ApiBearerAuth()
  @ApiOkResponse({ schema: {
    type: 'array', items: {
      type: 'object', required: ['id', 'userId', 'ownerId', 'fullName', 'role', 'status', 'createdAt'],
      properties: {
        ...namedSchema('fullName').properties,
        userId: { type: 'string', format: 'uuid' },
        ownerId: { type: 'string', format: 'uuid' },
        role: { type: 'string', enum: ['student', 'parent'] },
        status: { type: 'string', enum: ['pending', 'approved', 'rejected'] },
        createdAt: { type: 'string', format: 'date-time' },
      },
    },
  } })
  @ApiUnauthorizedResponse({ description: 'An active session is required.' })
  @ApiForbiddenResponse({ description: 'The current roles do not grant access to registration requests.' })
  list(@Req() request: AuthenticatedRequest): Promise<RegistrationRequest[]> {
    return this.workflows.listRegistrations(request.auth.userId);
  }

  /** Approves a registration request and creates its relationship. */
  @Post('registration-requests/:id/approve')
  @HttpCode(204)
  @ApiBearerAuth()
  @ApiNoContentResponse()
  @ApiForbiddenResponse({ description: 'The caller cannot review this request.' })
  @ApiNotFoundResponse({ description: 'Registration request or applicant not found.' })
  @ApiConflictResponse({ description: 'The request has already been reviewed.' })
  approve(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.workflows.reviewRegistration(request.auth.userId, id, 'approve');
  }

  /** Rejects a registration request. */
  @Post('registration-requests/:id/reject')
  @HttpCode(204)
  @ApiBearerAuth()
  @ApiNoContentResponse()
  @ApiForbiddenResponse({ description: 'The caller cannot review this request.' })
  @ApiNotFoundResponse({ description: 'Registration request not found.' })
  @ApiConflictResponse({ description: 'The request has already been reviewed.' })
  reject(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.workflows.reviewRegistration(request.auth.userId, id, 'reject');
  }

  /** Creates a direct relationship between active accounts as an administrator. */
  @Put('relationships/:owners/:ownerId/students/:studentId')
  @HttpCode(204)
  @ApiBearerAuth()
  @ApiParam({ name: 'owners', enum: ['parents', 'tutors'] })
  @ApiNoContentResponse({ description: 'The direct relationship exists.' })
  @ApiBadRequestResponse({ description: 'Invalid accounts, roles or identifiers.' })
  @ApiForbiddenResponse({ description: 'An administrator is required.' })
  @ApiNotFoundResponse({ description: 'One of the accounts does not exist.' })
  link(
    @Req() request: AuthenticatedRequest,
    @Param('owners', new ParseEnumPipe({ parents: 'parents', tutors: 'tutors' })) owners: 'parents' | 'tutors',
    @Param('ownerId', ParseUUIDPipe) ownerId: string,
    @Param('studentId', ParseUUIDPipe) studentId: string,
  ) {
    return this.workflows.addRelationship(request.auth.userId, owners === 'parents' ? 'parent' : 'tutor', ownerId, studentId);
  }

  /** Removes a direct parent or tutor relationship to a student. */
  @Delete('relationships/:owners/:ownerId/students/:studentId')
  @HttpCode(204)
  @ApiBearerAuth()
  @ApiParam({ name: 'owners', enum: ['parents', 'tutors'] })
  @ApiNoContentResponse()
  unlink(
    @Req() request: AuthenticatedRequest,
    @Param('owners', new ParseEnumPipe({ parents: 'parents', tutors: 'tutors' })) owners: 'parents' | 'tutors',
    @Param('ownerId', ParseUUIDPipe) ownerId: string,
    @Param('studentId', ParseUUIDPipe) studentId: string,
  ) {
    return this.workflows.removeRelationship(request.auth.userId, owners === 'parents' ? 'parent' : 'tutor', ownerId, studentId);
  }

  /** Adds a student or tutor to a class. */
  @Put('classes/:classId/:members/:id')
  @HttpCode(204)
  @ApiBearerAuth()
  @ApiParam({ name: 'members', enum: ['students', 'tutors'] })
  @ApiNoContentResponse()
  @ApiBadRequestResponse({ description: 'Invalid identifiers or ineligible member.' })
  @ApiUnauthorizedResponse({ description: 'An active session is required.' })
  @ApiForbiddenResponse({ description: 'The caller cannot add this member. A tutor needs a direct pupil link and a teaching assignment in the group.' })
  @ApiNotFoundResponse({ description: 'Group or account not found.' })
  addMember(
    @Req() request: AuthenticatedRequest,
    @Param('classId', ParseUUIDPipe) classId: string,
    @Param('members', new ParseEnumPipe({ students: 'students', tutors: 'tutors' })) members: 'students' | 'tutors',
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.workflows.setClassMember(request.auth.userId, members === 'students' ? 'student' : 'tutor', classId, id, true);
  }

  /** Removes a student or tutor from a class. */
  @Delete('classes/:classId/:members/:id')
  @HttpCode(204)
  @ApiBearerAuth()
  @ApiParam({ name: 'members', enum: ['students', 'tutors'] })
  @ApiNoContentResponse()
  @ApiBadRequestResponse({ description: 'Invalid group, account or membership type.' })
  @ApiUnauthorizedResponse({ description: 'An active session is required.' })
  @ApiForbiddenResponse({ description: 'The caller cannot remove this member.' })
  @ApiNotFoundResponse({ description: 'Group or account not found.' })
  removeMember(
    @Req() request: AuthenticatedRequest,
    @Param('classId', ParseUUIDPipe) classId: string,
    @Param('members', new ParseEnumPipe({ students: 'students', tutors: 'tutors' })) members: 'students' | 'tutors',
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.workflows.setClassMember(request.auth.userId, members === 'students' ? 'student' : 'tutor', classId, id, false);
  }

  /** Issues a recovery token for secure delivery to the account holder. */
  @Post('users/:id/password-recovery')
  @Header('Cache-Control', 'no-store')
  @ApiBearerAuth()
  @ApiCreatedResponse({ schema: {
    type: 'object', required: ['token'], properties: { token: { type: 'string', minLength: 43, maxLength: 43 } },
  } })
  issueRecovery(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.workflows.issueRecovery(request.auth.userId, id);
  }

  /** Changes the password using a valid, unused recovery token. */
  @Post('auth/password-recovery')
  @Public()
  @UseGuards(ThrottlerGuard)
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  @ApiBody({ schema: {
    type: 'object', required: ['token', 'password'], properties: {
      token: { type: 'string', minLength: 43, maxLength: 43, writeOnly: true },
      password: { type: 'string', format: 'password', minLength: 8, maxLength: 128, writeOnly: true },
    },
  } })
  @ApiNoContentResponse()
  recover(@Body() body: unknown) {
    return this.workflows.recoverPassword(body);
  }
}
