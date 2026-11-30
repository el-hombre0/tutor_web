import {
  Body, Controller, Delete, Get, Header, HttpCode, Inject, Param, ParseEnumPipe, ParseUUIDPipe, Post, Put, Req, UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth, ApiBody, ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiParam, ApiTags,
} from '@nestjs/swagger';
import { ThrottlerGuard } from '@nestjs/throttler';
import { Public, type AuthenticatedRequest } from './access-token.guard.js';
import { AccountWorkflows, type RegistrationRequest } from './account-workflows.js';

@ApiTags('Account workflows')
@Controller()
export class AccountWorkflowsController {
  constructor(@Inject(AccountWorkflows) private readonly workflows: Pick<AccountWorkflows,
    'listRegistrations' | 'reviewRegistration' | 'removeRelationship' | 'setClassMember' | 'issueRecovery' | 'recoverPassword'>) {}

  /** Lists the registration requests visible to the authenticated user. */
  @Get('registration-requests')
  @Header('Cache-Control', 'no-store')
  @ApiBearerAuth()
  @ApiOkResponse({ description: 'Registration requests within the caller’s scope.' })
  list(@Req() request: AuthenticatedRequest): Promise<RegistrationRequest[]> {
    return this.workflows.listRegistrations(request.auth.userId);
  }

  /** Approves a registration request and creates its relationship. */
  @Post('registration-requests/:id/approve')
  @HttpCode(204)
  @ApiBearerAuth()
  @ApiNoContentResponse()
  approve(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.workflows.reviewRegistration(request.auth.userId, id, 'approve');
  }

  /** Rejects a registration request. */
  @Post('registration-requests/:id/reject')
  @HttpCode(204)
  @ApiBearerAuth()
  @ApiNoContentResponse()
  reject(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.workflows.reviewRegistration(request.auth.userId, id, 'reject');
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
