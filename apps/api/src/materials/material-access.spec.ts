import { describe, expect, it } from 'vitest';
import { canAccessMaterial, type MaterialAction, type MaterialGrant } from './material-access.js';

describe('closed material access', () => {
  const actions: MaterialAction[] = ['read', 'download', 'comment', 'edit', 'rollback', 'manageAccess', 'delete'];
  const grants: MaterialGrant[] = [
    { target: 'user', id: 'reader', action: 'download' },
    { target: 'group', id: 'class', action: 'comment' },
    { target: 'user', id: 'editor', action: 'edit' },
    { target: 'group', id: 'reviewers', action: 'rollback' },
    { target: 'user', id: 'child', action: 'read' },
  ];
  const material = { ownerId: 'owner', grants };

  it.each<{
    label: string; id: string; roles: string[]; groupIds: string[]; allowed: MaterialAction[];
  }>([
    { label: 'owner', id: 'owner', roles: ['student'], groupIds: [], allowed: actions },
    { label: 'direct recipient', id: 'reader', roles: ['parent'], groupIds: [], allowed: ['read', 'download'] },
    { label: 'reader only', id: 'child', roles: ['student'], groupIds: [], allowed: ['read'] },
    { label: 'current group member', id: 'member', roles: ['student'], groupIds: ['class'], allowed: ['read', 'comment'] },
    { label: 'unrelated tutor', id: 'other', roles: ['tutor'], groupIds: ['other-class'], allowed: [] },
    { label: 'parent of reader', id: 'parent', roles: ['parent', 'tutor'], groupIds: [], allowed: [] },
    { label: 'admin', id: 'admin', roles: ['admin'], groupIds: [], allowed: ['read', 'download'] },
    { label: 'tech admin', id: 'tech', roles: ['tech_admin'], groupIds: [], allowed: ['read', 'download'] },
    { label: 'global role and direct edit', id: 'editor', roles: ['tutor', 'tech_admin'], groupIds: [], allowed: ['read', 'download', 'edit'] },
    { label: 'group rollback', id: 'member', roles: ['tutor'], groupIds: ['reviewers'], allowed: ['read', 'rollback'] },
    { label: 'direct and group grants', id: 'reader', roles: ['student'], groupIds: ['class'], allowed: ['read', 'download', 'comment'] },
    { label: 'user ID matching a group ID', id: 'class', roles: [], groupIds: ['reader'], allowed: [] },
  ])('$label', ({ id, roles, groupIds, allowed }) => {
    expect(actions.filter(action => canAccessMaterial({ id, roles, groupIds }, material, action))).toEqual(allowed);
  });

  it.each(['user', 'group'] as const)('rejects a malformed %s grant for deletion', target => {
    const actor = { id: 'editor', roles: ['admin'], groupIds: ['class'] };
    const grant: MaterialGrant = {
      target, id: target === 'user' ? actor.id : 'class',
      // @ts-expect-error Deletion cannot be delegated, even if a stored grant is malformed.
      action: 'delete',
    };
    expect(canAccessMaterial(actor, { ...material, grants: [grant] }, 'delete')).toBe(false);
  });

  it('rechecks remaining permissions after leaving a group and revoking a direct grant', () => {
    const actor = { id: 'reader', roles: ['student'], groupIds: ['class'] };
    const afterLeaving = { ...actor, groupIds: [] };
    expect(canAccessMaterial(actor, material, 'comment')).toBe(true);
    expect(canAccessMaterial(afterLeaving, material, 'comment')).toBe(false);
    expect(canAccessMaterial(afterLeaving, material, 'download')).toBe(true);
    const afterRevocation = { ...material, grants: grants.filter(grant => grant.id !== 'reader') };
    expect(canAccessMaterial(afterLeaving, afterRevocation, 'read')).toBe(false);
    expect(canAccessMaterial(actor, afterRevocation, 'comment')).toBe(true);
  });
});
