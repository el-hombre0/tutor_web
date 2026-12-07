import { HttpException } from '@nestjs/common';
import type { DataSource, EntityManager } from 'typeorm';

type AuditAction =
  | 'account.bootstrap' | 'account.tutor_created' | 'account.blocked' | 'account.unblocked'
  | 'registration.approved' | 'registration.rejected'
  | 'relationship.added' | 'relationship.removed'
  | 'class.created' | 'class.renamed' | 'class.deleted'
  | 'module.created' | 'module.updated' | 'module.teacher_assigned'
  | 'module.group_added' | 'module.group_removed' | 'module.student_added' | 'module.student_removed'
  | 'lesson.created' | 'lesson.updated' | 'lesson.submitted' | 'lesson.graded'
  | 'student.education_finished' | 'student.archived' | 'student.transferred'
  | 'role.assigned' | 'role.removed'
  | 'password.recovery_issued' | 'password.recovered'
  | 'session.revoked' | 'audit.read_granted' | 'audit.read_revoked' | 'profile.updated';

type AuditResult = 'success' | 'denied' | 'not_found' | 'invalid' | 'conflict' | 'failed';

export interface AuditEvent {
  actorId?: string;
  source?: 'deployment';
  action: AuditAction;
  objectType: 'user' | 'registration_request' | 'session' | 'parent_student' | 'tutor_student' | 'class' | 'class_student' | 'class_tutor' | 'module' | 'lesson';
  objectId?: string;
  relatedId?: string;
  role?: 'admin' | 'tech_admin' | 'tutor' | 'student' | 'parent';
}

/** Records an event using an allowlist of typed identifiers and outcomes. */
export async function recordAudit(
  db: Pick<DataSource, 'query'>, event: AuditEvent, result: AuditResult = 'success',
): Promise<void> {
  await db.query(
    `INSERT INTO audit_events (actor_kind, actor_id, action, object_type, object_id, related_id, role, result)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [event.actorId ? 'user' : event.source ?? 'anonymous', event.actorId ?? null,
      event.action, event.objectType, event.objectId ?? null, event.relatedId ?? null, event.role ?? null, result],
  );
}

/** Commits successful events with the mutation and records failures after rollback. */
export async function auditMutation<T>(
  db: Pick<DataSource, 'query' | 'transaction'>,
  attempt: AuditEvent,
  mutate: (tx: EntityManager) => Promise<T>,
  identify?: (value: T) => Pick<AuditEvent, 'actorId' | 'objectId' | 'relatedId'> | null,
): Promise<T> {
  try {
    return await db.transaction(async (tx) => {
      const value = await mutate(tx);
      const identifiers = identify?.(value);
      if (identifiers !== null) await recordAudit(tx, { ...attempt, ...identifiers });
      return value;
    });
  } catch (error) {
    await recordAudit(db, attempt, failureResult(error));
    throw error;
  }
}

/** Revokes a user's sessions and records each revoked session in the caller's transaction. */
export async function revokeAccountSessions(db: Pick<DataSource, 'query'>, actorId: string, userId: string): Promise<void> {
  await db.query(`
    WITH revoked AS (
      UPDATE refresh_sessions SET revoked_at = now() WHERE user_id = $2 AND revoked_at IS NULL RETURNING id
    )
    INSERT INTO audit_events (actor_kind, actor_id, action, object_type, object_id, related_id, result)
    SELECT 'user', $1, 'session.revoked', 'session', id, $2, 'success' FROM revoked`, [actorId, userId]);
}

function failureResult(error: unknown): AuditResult {
  if (error instanceof HttpException) {
    switch (error.getStatus()) {
      case 400: return 'invalid';
      case 401:
      case 403: return 'denied';
      case 404: return 'not_found';
      case 409: return 'conflict';
    }
  }
  return 'failed';
}
