interface ModuleActor {
  id: string;
  roles: readonly string[];
  enrolled: boolean;
}

interface AssignmentAccess {
  id: string;
  moduleId: string;
  assignedToActor: boolean;
}

interface SubmissionAccess {
  assignmentId: string;
  authorId: string;
}

export type ModuleAction =
  | { type: 'open' | 'edit' | 'roster' | 'readMaterials' | 'manageParticipants' | 'publishMaterials' | 'manageHomework' }
  | { type: 'readHomework' | 'submitHomework'; assignment: AssignmentAccess }
  | { type: 'readSubmission' | 'reviewHomework'; assignment: AssignmentAccess; submission: SubmissionAccess };

/** Identifies roles with administrative access to subject modules. */
export function isModuleStaff(roles: readonly string[]): boolean {
  return roles.includes('admin') || roles.includes('tech_admin');
}

/** Checks whether the actor can create a module with the selected teacher. */
export function canChooseModuleTeacher(actor: Pick<ModuleActor, 'id' | 'roles'>, teacherId: string): boolean {
  return isModuleStaff(actor.roles) || (actor.roles.includes('tutor') && actor.id === teacherId);
}

/** Applies an action to server-resolved membership, assignment and submission data. */
export function canAccessModule(
  actor: ModuleActor, module: { id: string; teacherId: string; createdById: string | null }, action: ModuleAction,
): boolean {
  const manages = canChooseModuleTeacher(actor, module.teacherId);
  const learns = actor.roles.includes('student') && actor.enrolled;
  const edits = isModuleStaff(actor.roles) || (actor.roles.includes('tutor') && actor.id === module.createdById);
  switch (action.type) {
    case 'open':
      return manages || learns || edits;
    case 'edit':
      return edits;
    case 'roster':
    case 'readMaterials':
      return manages || learns;
    case 'manageParticipants':
    case 'publishMaterials':
    case 'manageHomework':
      return manages;
    case 'readHomework':
      return action.assignment.moduleId === module.id && (manages || (learns && action.assignment.assignedToActor));
    case 'submitHomework':
      return learns && action.assignment.moduleId === module.id && action.assignment.assignedToActor;
    case 'readSubmission':
      return learns && action.assignment.moduleId === module.id && action.assignment.assignedToActor &&
        action.submission.assignmentId === action.assignment.id && action.submission.authorId === actor.id;
    case 'reviewHomework':
      return manages && action.assignment.moduleId === module.id && action.submission.assignmentId === action.assignment.id;
  }
}
