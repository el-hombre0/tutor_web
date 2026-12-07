'use server';

import { cookies, headers } from 'next/headers';
import { requestAccount, requestAuth, requestLogout, requestWithSession } from '@/lib/auth-api';
import { isSessionOriginAllowed } from '@/lib/session-origin';

export interface RegistryUser {
  id: string;
  fullName: string;
  email: string;
  status: 'active' | 'inactive' | 'blocked';
  roles?: string[];
  canManage?: boolean;
}

export interface AuditEntry {
  id: string;
  occurredAt: string;
  actorKind: 'user' | 'anonymous' | 'deployment';
  actorId: string | null;
  action: string;
  objectType: string;
  objectId: string | null;
  relatedId: string | null;
  role: string | null;
  result: string;
}

export interface AuditPage {
  events: AuditEntry[];
  nextBeforeId: string | null;
}

export type AuditResult =
  | { kind: 'page'; page: AuditPage }
  | { kind: 'expired' | 'forbidden' }
  | { kind: 'error'; message: string };

interface NamedStudentContact { id: string; fullName: string }
interface StudentGroup { id: string; name: string }
interface StudentSummary extends NamedStudentContact { status: 'active' | 'archived' }
export interface StudentCard extends StudentSummary {
  parents: NamedStudentContact[];
  tutors: NamedStudentContact[];
  groupTutors: Array<NamedStudentContact & { groups: StudentGroup[] }>;
  groups: StudentGroup[];
  addableGroups: StudentGroup[];
  canManageRelationships: boolean;
  canFinishEducation: boolean;
}
type StudentCommand =
  | { type: 'list'; q?: string; groupId?: string; status?: string }
  | { type: 'get' | 'modules'; id: string };
export interface ModuleSummary { id: string; subject: string; period: string; teacher: NamedStudentContact }
export interface ModuleCard extends ModuleSummary {
  semester: number | null;
  year: number | null;
  canEdit: boolean;
  showGroupmates: boolean;
}
interface StudentModuleSummary extends ModuleSummary { canOpen: boolean }
export type StudentResult =
  | { kind: 'list'; students: StudentSummary[]; groups: StudentGroup[]; canLookupModules: boolean }
  | { kind: 'card'; student: StudentCard }
  | { kind: 'modules'; modules: StudentModuleSummary[] }
  | { kind: 'expired' | 'forbidden' | 'module-lookup' }
  | { kind: 'error'; message: string };

interface ModuleParticipant { fullName: string }
interface ModuleRoster { participants: ModuleParticipant[]; groupmates: ModuleParticipant[] }
type ModuleOperationFailure =
  | { kind: 'expired' | 'forbidden' }
  | { kind: 'error'; message: string };
type ModuleReadFailure = ModuleOperationFailure | { kind: 'not-found' };
type ModuleParticipantKind = 'students' | 'groups';
export interface ModuleParticipantOptions { linked: StudentGroup[]; candidates: StudentGroup[] }
export type ModuleParticipants = Record<ModuleParticipantKind, ModuleParticipantOptions>;
export type ModuleParticipantChange = { kind: ModuleParticipantKind; participantId: string } & (
  { type: 'add' | 'remove' } | { type: 'replace'; replacementId: string }
);
export type ModuleResult = {
  kind: 'module'; module: ModuleCard; roster: ModuleRoster | null;
  participants: ModuleParticipants | null; participantError: boolean;
} | ModuleReadFailure;
export interface ModuleCreationOptions {
  defaultTeacherId: string;
  canAssignTeacher: boolean;
  teachers: NamedStudentContact[];
}
export type ModuleListResult = {
  kind: 'modules'; modules: ModuleSummary[];
  creation: ModuleCreationOptions | null;
  creationError: boolean;
} | ModuleReadFailure;
export type ModuleCreateResult = { kind: 'created'; id: string } | ModuleOperationFailure;

export interface GroupDirectory {
  groups: StudentGroup[];
  canCreate: boolean;
  canAssignTutors: boolean;
  tutorCandidates: NamedStudentContact[];
}
export interface GroupCard extends StudentGroup {
  tutors: NamedStudentContact[];
  students: NamedStudentContact[];
  studentCandidates: NamedStudentContact[];
  canManage: boolean;
}
type GroupCommand =
  | { type: 'list' }
  | { type: 'get' | 'delete'; id: string }
  | { type: 'create'; name: string; tutorId?: string }
  | { type: 'rename'; id: string; name: string }
  | { type: 'add-member' | 'remove-member'; id: string; members: 'students' | 'tutors'; memberId: string };
export type GroupResult =
  | { kind: 'list'; directory: GroupDirectory }
  | { kind: 'card'; group: GroupCard }
  | { kind: 'created'; id: string }
  | WorkflowResult;

type RelationshipCommand =
  | { type: 'add-link' | 'remove-link'; owners: 'parents' | 'tutors'; ownerId: string; studentId: string }
  | { type: 'add-to-group'; groupId: string; studentId: string };
type WorkflowResult =
  | { kind: 'updated' | 'expired' | 'forbidden' | 'conflict' }
  | { kind: 'error'; message: string };

export type EducationCommand =
  | { operation: 'finish' | 'archive' }
  | { operation: 'transfer'; sourceTutorId: string; targetTutorId: string };
export interface EducationPreview {
  sourceTutor: NamedStudentContact | null;
  targetTutor: NamedStudentContact | null;
  alreadyLinked: boolean;
  groups: Array<StudentGroup & {
    tutors: NamedStudentContact[];
    students: NamedStudentContact[];
    effect: 'leave' | 'keep' | 'hide-from-roster';
  }>;
  revision: string;
}

interface RegistrationRequest {
  id: string;
  fullName: string;
  role: 'student' | 'parent';
  status: 'pending' | 'approved' | 'rejected';
  createdAt: string;
}
type RegistrationCommand = { type: 'list' } | { type: 'approve' | 'reject'; id: string };
export type RegistrationResult = { kind: 'registrations'; registrations: RegistrationRequest[] } | WorkflowResult;

type UserCommand =
  | { type: 'list' }
  | { type: 'get' | 'block' | 'unblock'; id: string }
  | { type: 'assign' | 'remove'; id: string; role: 'admin' | 'tech_admin' }
  | { type: 'create'; email: string; fullName: string; password: string };

export type UserResult =
  | { kind: 'list'; users: RegistryUser[] }
  | { kind: 'user'; user: RegistryUser }
  | { kind: 'updated' | 'expired' | 'forbidden' }
  | { kind: 'error'; message: string };

interface RegistrationInput { email: string; password: string; fullName: string; role: 'student' | 'parent'; code: string; consent: boolean }
interface LoginInput { email: string; password: string }
type ActionResult = { kind: 'pending' | 'authenticated' } | { kind: 'error'; message: string };

export interface PersonalProfile { fullName: string; email: string }
interface ProfileUpdate extends PersonalProfile { currentPassword?: string }
export type ProfileResult =
  | { kind: 'profile'; profile: PersonalProfile }
  | { kind: 'expired' }
  | { kind: 'error'; message: string; field?: 'email' | 'currentPassword' };

/** Submits an invitation-based registration to the API. */
export async function registerAction(input: RegistrationInput): Promise<ActionResult> {
  const result = await requestAuth(apiUrl(), 'register', input, fetch);
  if (result.kind !== 'pending' && result.kind !== 'error') return { kind: 'error', message: 'Сервер вернул неожиданный ответ.' };
  return result;
}

/** Authenticates a user and stores both tokens in HTTP-only cookies. */
export async function loginAction(input: LoginInput): Promise<ActionResult> {
  if (!await allowSessionAction()) return rejectedOrigin();
  const result = await requestAuth(apiUrl(), 'login', input, fetch);
  if (result.kind === 'authenticated') {
    writeTokens(await cookies(), result);
    return { kind: 'authenticated' };
  }
  if (result.kind !== 'error') return { kind: 'error', message: 'Сервер вернул неожиданный ответ.' };
  return result;
}

/** Returns the private account code and refreshes cookies when required. */
export async function accountAction() {
  if (!await allowSessionAction()) return rejectedOrigin();
  const jar = await cookies();
  return requestAccount(apiUrl(), readTokens(jar), fetch, (tokens) => writeTokens(jar, tokens));
}

/** Reads or updates the profile using the current browser session. */
export async function profileAction(update?: ProfileUpdate): Promise<ProfileResult> {
  if (!await allowSessionAction()) return rejectedOrigin();
  const jar = await cookies();
  const options = update === undefined ? undefined : {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(update),
  };
  const result = await requestWithSession(
    apiUrl(), readTokens(jar), fetch, (tokens) => writeTokens(jar, tokens), '/auth/me/profile', options,
  );
  if (result.kind !== 'response') return result;
  const { response } = result;
  if (response.status === 403) return { kind: 'error', field: 'currentPassword', message: 'Укажите верный текущий пароль.' };
  if (response.status === 409) return { kind: 'error', field: 'email', message: 'Этот адрес уже используется.' };
  if (response.status === 400) return { kind: 'error', message: 'Проверьте ФИО и электронную почту.' };
  if (response.status === 429) return { kind: 'error', message: 'Слишком много попыток. Попробуйте через минуту.' };
  if (response.ok) {
    const data: unknown = await response.json().catch(() => null);
    if (data && typeof data === 'object' && 'fullName' in data && typeof data.fullName === 'string'
      && 'email' in data && typeof data.email === 'string') {
      return { kind: 'profile', profile: { fullName: data.fullName, email: data.email } };
    }
  }
  return { kind: 'error', message: update === undefined ? 'Не удалось загрузить профиль.' : 'Не удалось сохранить изменения.' };
}

/** Revokes the active browser session and expires its cookies. */
export async function logoutAction() {
  if (!await allowSessionAction()) return rejectedOrigin();
  const jar = await cookies();
  const refreshToken = jar.get(tokenCookieName('refresh'))?.value;
  const result = refreshToken
    ? await requestLogout(apiUrl(), refreshToken, fetch)
    : { kind: 'logged-out' as const };
  if (result.kind === 'logged-out') {
    jar.set(tokenCookieName('access'), '', cookieOptions(0));
    jar.set(tokenCookieName('refresh'), '', cookieOptions(0));
  }
  return result;
}

/** Uses the current session to read or manage accounts through the registry API. */
export async function usersAction(command: UserCommand): Promise<UserResult> {
  if (!await allowSessionAction()) return rejectedOrigin();
  const request = registryRequest(command);
  if (!request) return { kind: 'error', message: 'Некорректный запрос.' };

  const jar = await cookies();
  const result = await requestWithSession(
    apiUrl(), readTokens(jar), fetch, (tokens) => writeTokens(jar, tokens), request.path, request.options,
  );
  if (result.kind !== 'response') return result;
  const { response } = result;
  if (response.status === 403) return { kind: 'forbidden' };
  if (response.status === 404) return { kind: 'error', message: 'Учётная запись не найдена.' };
  if (response.status === 409) return { kind: 'error', message: 'Этот адрес электронной почты уже зарегистрирован.' };
  if (response.status === 400) return { kind: 'error', message: 'Проверьте данные формы.' };
  if (response.status === 204) return { kind: 'updated' };
  if (response.ok) {
    if (command.type === 'list') return { kind: 'list', users: await response.json() };
    return { kind: 'user', user: await response.json() };
  }
  return { kind: 'error', message: 'Сервер временно недоступен. Попробуйте позже.' };
}

/** Loads a page of audit events using the current session and audit permission. */
export async function auditAction(beforeId?: string): Promise<AuditResult> {
  if (!await allowSessionAction()) return rejectedOrigin();
  if (beforeId !== undefined && (typeof beforeId !== 'string' || !/^[1-9][0-9]{0,18}$/.test(beforeId))) {
    return { kind: 'error', message: 'Не удалось открыть следующую страницу журнала.' };
  }
  const jar = await cookies();
  const path = beforeId === undefined ? '/audit' : `/audit?beforeId=${beforeId}`;
  const result = await requestWithSession(apiUrl(), readTokens(jar), fetch, (tokens) => writeTokens(jar, tokens), path);
  if (result.kind !== 'response') return result;
  if (result.response.status === 403) return { kind: 'forbidden' };
  if (result.response.ok) return { kind: 'page', page: await result.response.json() };
  return { kind: 'error', message: 'Не удалось загрузить журнал аудита.' };
}

/** Loads the pupil directory, a card or its independently authorized module list. */
export async function studentsAction(command: StudentCommand): Promise<StudentResult> {
  if (!await allowSessionAction()) return rejectedOrigin();
  const invalid = { kind: 'error', message: 'Проверьте параметры запроса.' } as const;
  let path: string;
  if ((command?.type === 'get' || command?.type === 'modules') && isUuid(command.id)) {
    path = `/students/${command.id}${command.type === 'modules' ? '/modules' : ''}`;
  } else if (command?.type === 'list') {
    const { q = '', groupId = '', status = 'active' } = command;
    if (typeof q !== 'string' || q.length > 255 || (groupId !== '' && !isUuid(groupId))
      || !['active', 'archived', 'all'].includes(status)) return invalid;
    const query = new URLSearchParams({ q, status });
    if (groupId) query.set('groupId', groupId);
    path = `/students?${query}`;
  } else return invalid;

  const jar = await cookies();
  const result = await requestWithSession(apiUrl(), readTokens(jar), fetch, (tokens) => writeTokens(jar, tokens), path);
  if (result.kind !== 'response') return result;
  if (command.type === 'list' && (result.response.ok || result.response.status === 403)) {
    const access = await requestWithSession(apiUrl(), readTokens(jar), fetch, (tokens) => writeTokens(jar, tokens),
      '/students/modules/access', { method: 'HEAD' });
    const canLookupModules = access.kind === 'response' && access.response.ok;
    if (result.response.ok) {
      const { students, groups } = await result.response.json();
      return { kind: 'list', students, groups, canLookupModules };
    }
    if (access.kind !== 'response') return access;
    return { kind: canLookupModules ? 'module-lookup' : 'forbidden' };
  }
  if (result.response.status === 403) return { kind: 'forbidden' };
  if (result.response.status === 404) return { kind: 'error', message: 'Карточка ученика не найдена.' };
  if (result.response.status === 400) return invalid;
  if (result.response.ok) {
    if (command.type === 'modules') return { kind: 'modules', modules: await result.response.json() };
    return { kind: 'card', student: await result.response.json() };
  }
  return { kind: 'error', message: 'Не удалось загрузить данные об учениках.' };
}

/** Loads the modules available to the current session. */
export async function moduleListAction(): Promise<ModuleListResult> {
  if (!await allowSessionAction()) return rejectedOrigin();
  const result = await readModulePart<ModuleSummary[]>('/modules');
  if (result.kind !== 'ok') return result;
  const creation = await readModulePart<ModuleCreationOptions>('/modules/creation-options');
  if (creation.kind === 'expired') return creation;
  return {
    kind: 'modules', modules: result.data, creation: creation.kind === 'ok' ? creation.data : null,
    creationError: creation.kind !== 'ok' && creation.kind !== 'forbidden',
  };
}

/** Creates a module using the active session and the submitted fields. */
export async function createModuleAction(fields: FormData): Promise<ModuleCreateResult> {
  if (!await allowSessionAction()) return rejectedOrigin();
  const input = moduleFormInput(fields);
  if (!input) return invalidModuleInput();
  const result = await workflowRequest('/modules', 'POST', input);
  if (result.kind !== 'response') return result;
  if (result.response.status === 403) return { kind: 'forbidden' };
  if (result.response.status === 400) return invalidModuleInput();
  if (result.response.status === 201) {
    const { id } = await result.response.json();
    if (isUuid(id)) return { kind: 'created', id };
  }
  return { kind: 'error', message: 'Не удалось создать учебный модуль.' };
}

/** Loads current teacher choices for the module edit form. */
export async function moduleEditOptionsAction() {
  if (!await allowSessionAction()) return rejectedOrigin();
  return readModulePart<ModuleCreationOptions>('/modules/creation-options');
}

/** Saves the edited module through the active session. */
export async function updateModuleAction(id: string, fields: FormData): Promise<WorkflowResult> {
  if (!await allowSessionAction()) return rejectedOrigin();
  const input = moduleFormInput(fields);
  if (!isUuid(id) || !input) return invalidModuleInput();
  const result = await workflowRequest(`/modules/${id}`, 'PATCH', input);
  if (result.kind === 'response' && result.response.status === 400) return invalidModuleInput();
  return workflowResult(result);
}

function moduleFormInput(fields: FormData) {
  if (!(fields instanceof FormData)) return;
  const rawSubject = fields.get('subject');
  const subject = typeof rawSubject === 'string' ? rawSubject.trim() : '';
  const semester = fields.get('semester');
  const year = fields.get('year');
  const teacherId = fields.get('teacherId') || undefined;
  if (!subject || subject.length > 255 ||
      (semester !== '1' && semester !== '2') || typeof year !== 'string' || !/^[1-9][0-9]{3}$/.test(year) ||
      (teacherId !== undefined && !isUuid(teacherId))) return;
  return { subject, semester: Number(semester), year: Number(year), teacherId };
}

function invalidModuleInput() {
  return { kind: 'error', message: 'Проверьте предмет, семестр, год и преподавателя.' } as const;
}

/** Loads the module and its current roster through the active session. */
export async function moduleAction(id: string): Promise<ModuleResult> {
  if (!await allowSessionAction()) return rejectedOrigin();
  if (!isUuid(id)) return { kind: 'not-found' };
  const path = `/modules/${id}`;
  const card = await readModulePart<ModuleCard>(path);
  if (card.kind !== 'ok') return card;
  const roster = await readModulePart<ModuleRoster>(`${path}/roster`);
  if (roster.kind !== 'ok' && (roster.kind !== 'forbidden' || !card.data.canEdit)) return roster;
  const participants = await readModulePart<ModuleParticipants>(`${path}/participants`);
  if (participants.kind === 'expired' || participants.kind === 'not-found') return participants;
  return {
    kind: 'module', module: card.data, roster: roster.kind === 'ok' ? roster.data : null,
    participants: participants.kind === 'ok' ? participants.data : null,
    participantError: participants.kind === 'error',
  };
}

/** Applies an enrollment change to the selected module using the active session. */
export async function changeModuleParticipant(id: string, change: ModuleParticipantChange): Promise<WorkflowResult> {
  if (!await allowSessionAction()) return rejectedOrigin();
  const invalid = { kind: 'error', message: 'Выберите ученика или группу.' } as const;
  if (!isUuid(id) || !change || (change.kind !== 'groups' && change.kind !== 'students') || !isUuid(change.participantId)) {
    return invalid;
  }
  const path = `/modules/${id}/${change.kind}/${change.participantId}`;
  switch (change.type) {
    case 'add': return workflowResult(await workflowRequest(path, 'PUT'));
    case 'remove': return workflowResult(await workflowRequest(path, 'DELETE'));
    case 'replace':
      if (!isUuid(change.replacementId)) return invalid;
      return workflowResult(await workflowRequest(path, 'PATCH', { replacementId: change.replacementId }));
    default: return invalid;
  }
}

async function readModulePart<T>(path: string): Promise<{ kind: 'ok'; data: T } | ModuleReadFailure> {
  const result = await workflowRequest(path, 'GET');
  if (result.kind !== 'response') return result;
  if (result.response.status === 403) return { kind: 'forbidden' };
  if (result.response.status === 404) return { kind: 'not-found' };
  if (result.response.ok) return { kind: 'ok', data: await result.response.json() };
  return { kind: 'error', message: 'Не удалось загрузить данные об учебных модулях.' };
}

/** Adds or removes a direct link, or adds the pupil to an eligible group. */
export async function relationshipsAction(command: RelationshipCommand): Promise<WorkflowResult> {
  if (!await allowSessionAction()) return rejectedOrigin();
  if (!isUuid(command?.studentId)) return { kind: 'error', message: 'Некорректный идентификатор ученика.' };
  const { studentId } = command;
  if (command.type === 'add-to-group' && isUuid(command.groupId)) {
    return workflowResult(await workflowRequest(`/classes/${command.groupId}/students/${studentId}`, 'PUT'));
  }
  if ((command.type === 'add-link' || command.type === 'remove-link')
    && (command.owners === 'parents' || command.owners === 'tutors') && isUuid(command.ownerId)) {
    const path = `/relationships/${command.owners}/${command.ownerId}/students/${studentId}`;
    return workflowResult(await workflowRequest(path, command.type === 'add-link' ? 'PUT' : 'DELETE'));
  }
  return { kind: 'error', message: 'Некорректные данные связи.' };
}

/** Previews or confirms an education operation using the current session. */
export async function educationAction(
  studentId: string, command: EducationCommand, revision?: string,
): Promise<{ kind: 'preview'; plan: EducationPreview } | WorkflowResult> {
  if (!await allowSessionAction()) return rejectedOrigin();
  if (!isUuid(studentId) || !command || typeof command !== 'object') {
    return { kind: 'error', message: 'Некорректные данные операции.' };
  }
  const { operation } = command;
  if (operation !== 'finish' && operation !== 'archive' && operation !== 'transfer') {
    return { kind: 'error', message: 'Некорректная операция.' };
  }
  if (operation === 'transfer' && (!isUuid(command.sourceTutorId) || !isUuid(command.targetTutorId))) {
    return { kind: 'error', message: 'Выберите обоих репетиторов.' };
  }
  if (revision !== undefined && (typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision))) {
    return { kind: 'error', message: 'Сначала проверьте условия операции.' };
  }
  const body = operation === 'transfer'
    ? { sourceTutorId: command.sourceTutorId, targetTutorId: command.targetTutorId, revision }
    : { revision };
  const path = `/students/${studentId}/${operation}`;
  const result = await workflowRequest(revision === undefined ? `${path}/preview` : path, 'POST', body);
  if (revision === undefined && result.kind === 'response' && result.response.ok) {
    return { kind: 'preview', plan: await result.response.json() };
  }
  return workflowResult(result);
}

/** Reads groups or sends a group and roster change through the active session. */
export async function groupsAction(command: GroupCommand): Promise<GroupResult> {
  if (!await allowSessionAction()) return rejectedOrigin();
  if (!command || typeof command !== 'object') return { kind: 'error', message: 'Некорректные данные группы.' };
  if (command.type === 'list') {
    const result = await workflowRequest('/classes', 'GET');
    if (result.kind === 'response' && result.response.ok) return { kind: 'list', directory: await result.response.json() };
    return workflowResult(result);
  }
  if (command.type === 'create' || command.type === 'rename') {
    const name = typeof command.name === 'string' ? command.name.trim() : '';
    if (!name || name.length > 255 || name.includes('\0')) return { kind: 'error', message: 'Укажите название группы.' };
    if (command.type === 'create' && (command.tutorId === undefined || isUuid(command.tutorId))) {
      const result = await workflowRequest('/classes', 'POST', { name, tutorId: command.tutorId });
      if (result.kind === 'response' && result.response.status === 201) {
        const { id } = await result.response.json();
        return { kind: 'created', id };
      }
      return workflowResult(result);
    }
    if (command.type === 'rename' && isUuid(command.id)) {
      return workflowResult(await workflowRequest(`/classes/${command.id}`, 'PATCH', { name }));
    }
  }
  if ('id' in command && isUuid(command.id)) {
    const path = `/classes/${command.id}`;
    if (command.type === 'get') {
      const result = await workflowRequest(path, 'GET');
      if (result.kind === 'response' && result.response.ok) return { kind: 'card', group: await result.response.json() };
      return workflowResult(result);
    }
    if (command.type === 'delete') return workflowResult(await workflowRequest(path, 'DELETE'));
    if ((command.type === 'add-member' || command.type === 'remove-member') && isUuid(command.memberId)
      && (command.members === 'students' || command.members === 'tutors')) {
      return workflowResult(await workflowRequest(
        `${path}/${command.members}/${command.memberId}`, command.type === 'add-member' ? 'PUT' : 'DELETE',
      ));
    }
  }
  return { kind: 'error', message: 'Некорректные данные группы.' };
}

/** Reads the registration queue or submits a decision with the active session. */
export async function registrationRequestsAction(command: RegistrationCommand): Promise<RegistrationResult> {
  if (!await allowSessionAction()) return rejectedOrigin();
  if (command?.type === 'list') {
    const result = await workflowRequest('/registration-requests', 'GET');
    if (result.kind === 'response' && result.response.ok) {
      const registrations: RegistrationRequest[] = await result.response.json();
      return { kind: 'registrations', registrations };
    }
    return workflowResult(result);
  }
  if ((command?.type === 'approve' || command?.type === 'reject') && isUuid(command.id)) {
    return workflowResult(await workflowRequest(`/registration-requests/${command.id}/${command.type}`, 'POST'));
  }
  return { kind: 'error', message: 'Некорректная заявка.' };
}

async function workflowRequest(path: string, method: 'GET' | 'PUT' | 'DELETE' | 'POST' | 'PATCH', body?: object) {
  const jar = await cookies();
  const options = body ? { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { method };
  return requestWithSession(apiUrl(), readTokens(jar), fetch, (tokens) => writeTokens(jar, tokens), path, options);
}

function workflowResult(result: Awaited<ReturnType<typeof workflowRequest>>): WorkflowResult {
  if (result.kind !== 'response') return result;
  switch (result.response.status) {
    case 204: return { kind: 'updated' };
    case 403: return { kind: 'forbidden' };
    case 409: return { kind: 'conflict' };
    case 400: return { kind: 'error', message: 'Проверьте роли и статус участников.' };
    case 404: return { kind: 'error', message: 'Запись больше недоступна.' };
    default: return { kind: 'error', message: 'Не удалось выполнить запрос. Попробуйте позже.' };
  }
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
}

function registryRequest(command: UserCommand): { path: string; options?: RequestInit } | undefined {
  if (!command || typeof command !== 'object') return;
  if (command.type === 'list') return { path: '/users' };
  if (command.type === 'create') {
    const { email, fullName, password } = command;
    return {
      path: '/users',
      options: { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, fullName, password }) },
    };
  }
  if (typeof command.id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(command.id)) return;
  const path = `/users/${command.id}`;
  switch (command.type) {
    case 'get': return { path };
    case 'block': return { path: `${path}/block`, options: { method: 'PUT' } };
    case 'unblock': return { path: `${path}/block`, options: { method: 'DELETE' } };
    case 'assign':
    case 'remove':
      if (command.role !== 'admin' && command.role !== 'tech_admin') return;
      return { path: `${path}/roles/${command.role}`, options: { method: command.type === 'assign' ? 'PUT' : 'DELETE' } };
  }
}

function readTokens(jar: Awaited<ReturnType<typeof cookies>>) {
  return {
    accessToken: jar.get(tokenCookieName('access'))?.value,
    refreshToken: jar.get(tokenCookieName('refresh'))?.value,
  };
}

function apiUrl() {
  return process.env.API_URL ?? 'http://127.0.0.1:3001';
}

async function allowSessionAction() {
  const request = await headers();
  return isSessionOriginAllowed(request.get('origin'), request.get('host'), process.env.NODE_ENV === 'production');
}

function rejectedOrigin() {
  return { kind: 'error' as const, message: 'Запрос должен быть отправлен со страницы сайта.' };
}

function tokenCookieName(token: 'access' | 'refresh') {
  const prefix = process.env.NODE_ENV === 'production' ? '__Host-' : '';
  return `${prefix}${token}_token`;
}

function cookieOptions(maxAge: number) {
  return { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax' as const, path: '/', maxAge };
}

function writeTokens(jar: Awaited<ReturnType<typeof cookies>>, tokens: { accessToken: string; refreshToken: string }) {
  jar.set(tokenCookieName('access'), tokens.accessToken, cookieOptions(15 * 60));
  jar.set(tokenCookieName('refresh'), tokens.refreshToken, cookieOptions(30 * 24 * 60 * 60));
}
