import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiInternalServerErrorResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { ThrottlerGuard } from '@nestjs/throttler';
import { AuthService } from './auth.service.js';

@ApiTags('Auth')
@ApiTooManyRequestsResponse({
  description:
    'Limit of five requests per minute per IP to this endpoint exceeded.',
  headers: {
    'Retry-After': {
      description: 'Seconds until retry is allowed.',
      schema: { type: 'integer' },
    },
  },
  schema: errorSchema(429),
})
@ApiInternalServerErrorResponse({
  description: 'An unexpected server error occurred.',
  schema: errorSchema(500),
})
@Controller('auth')
@UseGuards(ThrottlerGuard)
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  /** Returns the current user's code. */
  @Get('me/code')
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
      'JWT is missing, invalid or expired, or the account is inactive or unavailable.',
    schema: errorSchema(401),
  })
  getOwnCode(@Headers('authorization') authorization: string | undefined) {
    return this.auth.getOwnCode(authorization);
  }

  /** Creates a pending registration request. */
  @Post('register')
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

  /** Exchanges active user credentials for a short-lived access token. */
  @Post('login')
  @HttpCode(200)
  @ApiOperation({ summary: 'Log in with email and password' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['email', 'password'],
      properties: { email: emailSchema(), password: passwordSchema() },
    },
  })
  @ApiOkResponse({
    description: 'An access token was issued for the active account.',
    schema: {
      type: 'object',
      required: ['accessToken'],
      properties: {
        accessToken: {
          type: 'string',
          description: 'JWT valid for 15 minutes.',
        },
      },
    },
  })
  @ApiBadRequestResponse({
    description: 'Invalid email or password format.',
    schema: errorSchema(400, 'Bad Request'),
  })
  @ApiUnauthorizedResponse({
    description: 'Invalid credentials or inactive account.',
    schema: errorSchema(401, 'Unauthorized'),
  })
  login(@Body() body: unknown) {
    return this.auth.login(body);
  }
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
