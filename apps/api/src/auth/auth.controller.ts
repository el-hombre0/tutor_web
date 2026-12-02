import {
  applyDecorators,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiInternalServerErrorResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { ThrottlerGuard } from '@nestjs/throttler';
import { Public, type AuthenticatedRequest } from './access-token.guard.js';
import { AuthService, type PersonalProfile, type SessionTokens } from './auth.service.js';

@ApiTags('Auth')
@ApiInternalServerErrorResponse({
  description: 'An unexpected server error occurred.',
  schema: errorSchema(500),
})
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  /** Returns the authenticated user's personal profile. */
  @Get('me/profile')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: "Get the authenticated user's personal profile" })
  @ApiBearerAuth()
  @ApiOkResponse(profileResponse())
  @ApiUnauthorizedResponse({ description: 'An active access JWT is required.', schema: errorSchema(401) })
  getOwnProfile(@Req() request: AuthenticatedRequest): Promise<PersonalProfile> {
    return this.auth.getOwnProfile(request.auth.userId);
  }

  /** Updates the authenticated user's personal profile. */
  @Put('me/profile')
  @RateLimited()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: "Update the authenticated user's name and login email" })
  @ApiBearerAuth()
  @ApiBody({ schema: {
    type: 'object', additionalProperties: false, required: ['fullName', 'email'], properties: {
      ...profileFields(), currentPassword: { ...passwordSchema(), description: 'Required only when the login email changes.' },
    },
  } })
  @ApiOkResponse(profileResponse())
  @ApiBadRequestResponse({ description: 'Invalid personal profile fields.', schema: errorSchema(400) })
  @ApiUnauthorizedResponse({ description: 'An active access JWT is required.', schema: errorSchema(401) })
  @ApiForbiddenResponse({ description: 'The current password is required or incorrect.', schema: errorSchema(403) })
  @ApiConflictResponse({ description: 'Email address is already registered.', schema: errorSchema(409) })
  updateOwnProfile(@Req() request: AuthenticatedRequest, @Body() body: unknown): Promise<PersonalProfile> {
    return this.auth.updateOwnProfile(request.auth.userId, request.auth.sessionId, body);
  }

  /** Returns the current user's code. */
  @Get('me/code')
  @RateLimited()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: "Get the authenticated user's connection code" })
  @ApiBearerAuth()
  @ApiOkResponse({
    description: "The active user's connection code.",
    headers: {
      'Cache-Control': { schema: { type: 'string', enum: ['no-store'] } },
    },
    schema: {
      type: 'object',
      required: ['code'],
      properties: { code: { type: 'string', minLength: 32, maxLength: 32 } },
    },
  })
  @ApiUnauthorizedResponse({
    description:
      'JWT, session or account is missing, invalid, expired, revoked or inactive.',
    schema: errorSchema(401),
  })
  getOwnCode(@Req() request: AuthenticatedRequest) {
    return this.auth.getOwnCode(request.auth.userId);
  }

  /** Creates a pending registration request. */
  @Post('register')
  @Public()
  @RateLimited()
  @ApiOperation({ summary: 'Submit a student or parent registration request' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['email', 'password', 'fullName', 'role', 'code', 'consent'],
      properties: {
        email: emailSchema(),
        password: {
          ...passwordSchema(),
          minLength: 8,
          pattern: '^(?=.*[a-z])(?=.*[A-Z])(?=.*[0-9]).{8,128}$',
          description:
            'Include an uppercase Latin letter, a lowercase Latin letter and a digit.',
        },
        fullName: {
          type: 'string',
          minLength: 1,
          maxLength: 255,
          description: 'Full name after trimming.',
        },
        role: { type: 'string', enum: ['student', 'parent'] },
        code: {
          type: 'string',
          minLength: 1,
          maxLength: 128,
          description:
            'Connection or invitation code from an active tutor for a student, or an active student for a parent.',
        },
        consent: { type: 'boolean', enum: [true] },
      },
    },
  })
  @ApiCreatedResponse({
    description: 'Registration request is pending approval.',
    schema: {
      type: 'object',
      required: ['status'],
      properties: { status: { type: 'string', enum: ['pending'] } },
    },
  })
  @ApiBadRequestResponse({
    description: 'Invalid registration data or invitation code.',
    schema: errorSchema(400, 'Bad Request'),
  })
  @ApiConflictResponse({
    description: 'Email address is already registered.',
    schema: errorSchema(409, 'Conflict'),
  })
  register(@Body() body: unknown) {
    return this.auth.register(body);
  }

  /** Exchanges active user credentials for access and refresh tokens. */
  @Post('login')
  @Public()
  @RateLimited()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Log in with email and password' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['email', 'password'],
      properties: { email: emailSchema(), password: passwordSchema() },
    },
  })
  @ApiOkResponse(tokenResponse())
  @ApiBadRequestResponse({
    description: 'Invalid email or password format.',
    schema: errorSchema(400, 'Bad Request'),
  })
  @ApiUnauthorizedResponse({
    description: 'Invalid credentials or inactive account.',
    schema: errorSchema(401, 'Unauthorized'),
  })
  login(@Body() body: unknown): Promise<SessionTokens> {
    return this.auth.login(body);
  }

  /** Rotates the current refresh token for its session. */
  @Post('refresh')
  @Public()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Rotate a refresh token and issue a new token pair' })
  @ApiBody(refreshBody())
  @ApiOkResponse(tokenResponse())
  @ApiUnauthorizedResponse({ description: 'Refresh token or account is inactive or invalid.', schema: errorSchema(401) })
  refresh(@Body() body: unknown): Promise<SessionTokens> {
    return this.auth.refresh(body);
  }

  /** Logs out by revoking the session for the supplied refresh token. */
  @Post('logout')
  @Public()
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Log out of a session using its current refresh token' })
  @ApiBody(refreshBody())
  @ApiNoContentResponse({ description: 'The session is revoked.' })
  @ApiUnauthorizedResponse({ description: 'Refresh token is invalid or superseded.', schema: errorSchema(401) })
  logout(@Body() body: unknown) {
    return this.auth.logout(body);
  }

  /** Revokes an owned session by ID. */
  @Delete('sessions/:id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Revoke one of the authenticated account’s sessions' })
  @ApiBearerAuth()
  @ApiNoContentResponse({ description: 'The session is revoked.' })
  @ApiBadRequestResponse({ description: 'Session ID must be a UUID.', schema: errorSchema(400, 'Bad Request') })
  @ApiUnauthorizedResponse({ description: 'An active access JWT is required.', schema: errorSchema(401) })
  @ApiNotFoundResponse({ description: 'No session with this ID belongs to the authenticated account.', schema: errorSchema(404) })
  revokeSession(@Req() request: AuthenticatedRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.auth.revokeSession(request.auth.userId, id);
  }
}

function RateLimited() {
  return applyDecorators(
    UseGuards(ThrottlerGuard),
    ApiTooManyRequestsResponse({
      description: 'Limit of five requests per minute per IP to this endpoint exceeded.',
      headers: {
        'Retry-After': {
          description: 'Seconds until retry is allowed',
          schema: { type: 'integer' },
        },
      },
      schema: errorSchema(429),
    }),
  );
}

function tokenResponse() {
  return {
    description: 'An access and refresh token pair for the session.',
    headers: { 'Cache-Control': { schema: { type: 'string', enum: ['no-store'] } } },
    schema: {
      type: 'object',
      required: ['accessToken', 'refreshToken'],
      properties: {
        accessToken: { type: 'string', description: 'JWT valid for 15 minutes.' },
        refreshToken: { type: 'string', description: 'Single-use credential valid for 30 days. Its prefix before the dot is the session ID.' },
      },
    },
  };
}

function profileFields() {
  return { fullName: { type: 'string', minLength: 1, maxLength: 255 }, email: emailSchema() };
}

function profileResponse() {
  return {
    description: 'The personal profile of the active account.',
    headers: { 'Cache-Control': { schema: { type: 'string', enum: ['no-store'] } } },
    schema: { type: 'object', required: ['fullName', 'email'], properties: profileFields() },
  };
}

function refreshBody() {
  return {
    schema: {
      type: 'object',
      required: ['refreshToken'],
      properties: { refreshToken: { type: 'string', minLength: 80, maxLength: 80, writeOnly: true } },
    },
  };
}

function emailSchema() {
  return {
    type: 'string',
    format: 'email',
    maxLength: 320,
    description: 'Email after trimming.',
  };
}

function passwordSchema() {
  return {
    type: 'string',
    format: 'password',
    minLength: 1,
    maxLength: 128,
    writeOnly: true,
  };
}

function errorSchema(statusCode: number, error?: string) {
  return {
    type: 'object',
    required: error
      ? ['statusCode', 'message', 'error']
      : ['statusCode', 'message'],
    properties: {
      statusCode: { type: 'integer', enum: [statusCode] },
      message: { type: 'string' },
      ...(error && { error: { type: 'string', enum: [error] } }),
    },
  };
}
