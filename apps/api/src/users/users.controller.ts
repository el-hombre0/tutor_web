import {
  Body, Controller, Delete, Get, Head, Header, HttpCode, Inject, Param, ParseUUIDPipe, Post, Put, Req,
} from '@nestjs/common';
import {
  ApiBadRequestResponse, ApiBearerAuth, ApiBody, ApiConflictResponse, ApiCreatedResponse,
  ApiForbiddenResponse, ApiNoContentResponse, ApiNotFoundResponse, ApiOkResponse, ApiParam, ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { AuthenticatedRequest } from '../auth/access-token.guard.js';
import { UsersService } from './users.service.js';

@ApiTags('Users')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'An active session is required.' })
@ApiForbiddenResponse({ description: 'The current roles do not permit this operation.' })
@Controller('users')
export class UsersController {
  constructor(
    @Inject(UsersService) private readonly users: Pick<UsersService, 'assertRegistryAccess' | 'list' | 'get' | 'createTutor' | 'setRole' | 'setBlocked'>,
  ) {}

  /** Checks whether the requester can open the account registry. */
  @Head()
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ description: 'The current user can open the registry.' })
  checkAccess(@Req() request: AuthenticatedRequest) {
    return this.users.assertRegistryAccess(request.auth.userId);
  }

  /** Lists the accounts visible to the requester. */
  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ schema: { type: 'array', items: userSchema() } })
  list(@Req() request: AuthenticatedRequest) {
    return this.users.list(request.auth.userId);
  }

  /** Reads an individual account in the requester's scope. */
  @Get(':id')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ schema: userSchema() })
  @ApiNotFoundResponse({ description: 'Account not found.' })
  get(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.users.get(request.auth.userId, id);
  }

  /** Creates an active tutor. */
  @Post()
  @Header('Cache-Control', 'no-store')
  @ApiBody({ schema: {
    type: 'object', required: ['email', 'password', 'fullName'], additionalProperties: false,
    properties: {
      email: { type: 'string', format: 'email', maxLength: 320 },
      password: { type: 'string', minLength: 8, maxLength: 128, writeOnly: true },
      fullName: { type: 'string', maxLength: 255 },
    },
  } })
  @ApiCreatedResponse({ schema: userSchema() })
  @ApiBadRequestResponse({ description: 'Invalid account details.' })
  @ApiConflictResponse({ description: 'An account with this email already exists.' })
  create(@Req() request: AuthenticatedRequest, @Body() body: unknown) {
    return this.users.createTutor(request.auth.userId, body);
  }

  /** Assigns an administrative role to another account. */
  @Put(':id/roles/:role')
  @HttpCode(204)
  @ApiParam({ name: 'role', enum: ['admin', 'tech_admin'] })
  @ApiNoContentResponse()
  @ApiNotFoundResponse({ description: 'Account not found.' })
  assignRole(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Param('role') role: string) {
    return this.users.setRole(request.auth.userId, id, role, true);
  }

  /** Removes an administrative role from another account. */
  @Delete(':id/roles/:role')
  @HttpCode(204)
  @ApiParam({ name: 'role', enum: ['admin', 'tech_admin'] })
  @ApiNoContentResponse()
  @ApiNotFoundResponse({ description: 'Account not found.' })
  removeRole(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Param('role') role: string) {
    return this.users.setRole(request.auth.userId, id, role, false);
  }

  /** Blocks another account and revokes its sessions. */
  @Put(':id/block')
  @HttpCode(204)
  @ApiNoContentResponse()
  @ApiNotFoundResponse({ description: 'Account not found.' })
  block(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.users.setBlocked(request.auth.userId, id, true);
  }

  /** Clears an account's block. */
  @Delete(':id/block')
  @HttpCode(204)
  @ApiNoContentResponse()
  @ApiNotFoundResponse({ description: 'Account not found.' })
  unblock(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.users.setBlocked(request.auth.userId, id, false);
  }
}

function userSchema() {
  return {
    type: 'object',
    required: ['id', 'email', 'fullName', 'status'],
    properties: {
      id: { type: 'string', format: 'uuid' },
      email: { type: 'string', format: 'email' },
      fullName: { type: 'string' },
      status: { type: 'string', enum: ['active', 'inactive', 'blocked'] },
      roles: { type: 'array', items: { type: 'string' }, description: 'Visible to administrators.' },
      canManage: { type: 'boolean', description: 'Visible to administrators. True for other accounts.' },
    },
  };
}
