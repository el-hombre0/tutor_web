import { canAccessModule, canChooseModuleTeacher, type ModuleAction } from './module-access.js';

describe('subject module permissions', () => {
  const moduleId = 'math';
  const teacherId = 'teacher';
  const module = { id: moduleId, teacherId, createdById: 'creator' };
  const assignment = { moduleId, id: 'hw', assignedToActor: true };
  const submission = { assignmentId: 'hw', authorId: 'student' };
  const actions: ModuleAction[] = [
    { type: 'open' }, { type: 'edit' }, { type: 'roster' }, { type: 'readMaterials' }, { type: 'readHomework', assignment }, { type: 'manageParticipants' },
    { type: 'publishMaterials' }, { type: 'manageHomework' },
    { type: 'submitHomework', assignment }, { type: 'readSubmission', assignment, submission },
    { type: 'reviewHomework', assignment, submission },
  ];

  it.each([
    ['teacher', ['tutor'], false, ['open', 'roster', 'readMaterials', 'readHomework', 'manageParticipants', 'publishMaterials', 'manageHomework', 'reviewHomework']],
    ['creator', ['tutor'], false, ['open', 'edit']],
    ['creator', ['student'], false, []],
    ['outsider', ['tutor'], false, []],
    ['staff', ['admin'], false, ['open', 'edit', 'roster', 'readMaterials', 'readHomework', 'manageParticipants', 'publishMaterials', 'manageHomework', 'reviewHomework']],
    ['technical', ['tech_admin'], false, ['open', 'edit', 'roster', 'readMaterials', 'readHomework', 'manageParticipants', 'publishMaterials', 'manageHomework', 'reviewHomework']],
    ['parent', ['parent'], false, []],
    ['student', ['student'], true, ['open', 'roster', 'readMaterials', 'readHomework', 'submitHomework', 'readSubmission']],
    ['student', ['student'], false, []],
    ['student', ['parent'], true, []],
    ['student', ['student', 'tutor'], true, ['open', 'roster', 'readMaterials', 'readHomework', 'submitHomework', 'readSubmission']],
    ['teacher', [], false, []],
  ] as const)('checks each action for %s with roles %j and membership %s', (id, roles, enrolled, allowed) => {
    expect(actions.filter(action => canAccessModule({ id, roles, enrolled }, module, action))
      .map(action => action.type)).toEqual(allowed);
  });

  it('requires an assigned task in this module and checks the owner and task of a submission', () => {
    const actor = { id: 'student', roles: ['student'], enrolled: true };
    expect(canAccessModule(actor, module, { type: 'submitHomework', assignment: { ...assignment, assignedToActor: false } })).toBe(false);
    expect(canAccessModule(actor, module, { type: 'submitHomework', assignment: { ...assignment, moduleId: 'foreign' } })).toBe(false);
    expect(canAccessModule(actor, module, { type: 'readSubmission', assignment, submission: { ...submission, authorId: 'peer' } })).toBe(false);
    expect(canAccessModule(actor, module, { type: 'readSubmission', assignment, submission: { ...submission, assignmentId: 'another-task' } })).toBe(false);
    expect(canAccessModule({ id: teacherId, roles: ['tutor'], enrolled: false }, module,
      { type: 'reviewHomework', assignment: { ...assignment, moduleId: 'foreign' }, submission })).toBe(false);
  });

  it('allows tutors to create for themselves and staff to select the teacher', () => {
    expect(canChooseModuleTeacher({ id: teacherId, roles: ['tutor'] }, teacherId)).toBe(true);
    expect(canChooseModuleTeacher({ id: teacherId, roles: ['tutor'] }, 'another')).toBe(false);
    expect(canChooseModuleTeacher({ id: 'admin', roles: ['admin'] }, 'another')).toBe(true);
    expect(canChooseModuleTeacher({ id: 'tech', roles: ['tech_admin'] }, 'tech')).toBe(true);
    expect(canChooseModuleTeacher({ id: 'student', roles: ['student'] }, 'student')).toBe(false);
  });
});
