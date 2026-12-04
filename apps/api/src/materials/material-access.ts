export type MaterialAction = 'read' | 'download' | 'comment' | 'edit' | 'rollback' | 'manageAccess' | 'delete';

export interface MaterialGrant {
  target: 'user' | 'group';
  id: string;
  action: Exclude<MaterialAction, 'manageAccess' | 'delete'>;
}

interface MaterialActor {
  id: string;
  roles: readonly string[];
  groupIds: readonly string[];
}

interface MaterialAccess {
  ownerId: string;
  grants: readonly MaterialGrant[];
}

/** Evaluates one action for an authenticated active user using current server-side membership and material grants. */
export function canAccessMaterial(actor: MaterialActor, material: MaterialAccess, action: MaterialAction): boolean {
  if (actor.id === material.ownerId) return true;
  if (action === 'manageAccess' || action === 'delete') return false;
  if ((action === 'read' || action === 'download') &&
      (actor.roles.includes('admin') || actor.roles.includes('tech_admin'))) return true;

  return material.grants.some(grant =>
    (action === 'read' || grant.action === action) &&
    ((grant.target === 'user' && grant.id === actor.id) ||
     (grant.target === 'group' && actor.groupIds.includes(grant.id))),
  );
}
