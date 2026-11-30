import { BadRequestException, Controller, ForbiddenException, Get, Head, Header, Inject, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiForbiddenResponse, ApiOkResponse, ApiQuery, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { DataSource } from 'typeorm';
import type { AuthenticatedRequest } from '../auth/access-token.guard.js';

export interface AuditEntry {
  id: string;
  occurredAt: Date;
  actorKind: 'user' | 'anonymous' | 'deployment';
  actorId: string | null;
  action: string;
  objectType: string;
  objectId: string | null;
  relatedId: string | null;
  role: string | null;
  result: string;
}

@ApiTags('Audit')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'An active session is required.' })
@ApiForbiddenResponse({ description: 'The audit.read permission is required.' })
@Controller('audit')
export class AuditController {
  constructor(@Inject(DataSource) private readonly db: Pick<DataSource, 'query'>) {}

  /** Checks whether the current user can see the journal. */
  @Head()
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ description: 'The account has audit.read permission.' })
  async checkAccess(@Req() request: AuthenticatedRequest): Promise<void> {
    await this.requirePermission(request.auth.userId);
  }

  /** Returns a bounded page of events in descending ID order. */
  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiQuery({ name: 'limit', required: false, schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } })
  @ApiQuery({ name: 'beforeId', required: false, schema: { type: 'string' } })
  @ApiOkResponse({ schema: {
    type: 'object',
    required: ['events', 'nextBeforeId'],
    properties: {
      events: { type: 'array', items: { type: 'object', properties: {
        id: { type: 'string' },
        occurredAt: { type: 'string', format: 'date-time' },
        actorKind: { type: 'string', enum: ['user', 'anonymous', 'deployment'] },
        action: { type: 'string' },
        objectType: { type: 'string' },
        actorId: { type: 'string', format: 'uuid', nullable: true },
        objectId: { type: 'string', format: 'uuid', nullable: true },
        relatedId: { type: 'string', format: 'uuid', nullable: true },
        role: { type: 'string', nullable: true },
        result: { type: 'string' },
      } } },
      nextBeforeId: { type: 'string', nullable: true },
    },
  } })
  async list(
    @Req() request: AuthenticatedRequest,
    @Query('limit') size?: string,
    @Query('beforeId') beforeId?: string,
  ): Promise<{ events: AuditEntry[]; nextBeforeId: string | null }> {
    await this.requirePermission(request.auth.userId);
    const limit = size === undefined ? 50 : Number(size);
    if (size !== undefined && (typeof size !== 'string' || !/^[1-9][0-9]{0,2}$/.test(size) || limit > 100)) {
      throw new BadRequestException('Некорректный размер страницы');
    }
    if (beforeId !== undefined && (typeof beforeId !== 'string' || !/^[1-9][0-9]{0,18}$/.test(beforeId) || BigInt(beforeId) > 9223372036854775807n)) {
      throw new BadRequestException('Некорректный курсор');
    }
    const rows: AuditEntry[] = await this.db.query(
      `SELECT id::text, occurred_at AS "occurredAt", actor_kind AS "actorKind", actor_id AS "actorId",
              action, object_type AS "objectType", object_id AS "objectId", related_id AS "relatedId", role, result
       FROM audit_events
       WHERE ($1::bigint IS NULL OR id < $1)
       ORDER BY audit_events.id DESC LIMIT $2`,
      [beforeId ?? null, limit + 1],
    );
    const events = rows.slice(0, limit);
    return { events, nextBeforeId: rows.length > limit ? events.at(-1)!.id : null };
  }

  private async requirePermission(userId: string): Promise<void> {
    const readers: unknown[] = await this.db.query('SELECT 1 FROM audit_readers WHERE user_id = $1', [userId]);
    if (!readers.length) throw new ForbiddenException();
  }
}
