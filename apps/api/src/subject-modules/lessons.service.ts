import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { auditMutation } from '../audit/audit.js';
import { activeRoles, lockAccounts } from '../auth/account-access.js';
import { canChooseModuleTeacher } from './module-access.js';
import { SubjectModules } from './subject-modules.service.js';

type Queries = Pick<DataSource, 'query'>;
export interface LessonSummary { id: string; title: string; deadline: Date | null }
interface Lesson extends LessonSummary { description: string; beforeDeadline: boolean }
export interface Attachment { id: string; name: string }
export interface Submission {
  id: string; studentId: string; studentName: string; answer: string;
  submittedAt: Date; score: number | null; gradeComment: string | null; revision: number; files: Attachment[];
}
export interface LessonFile { name: string; bytes: Buffer }
export interface FileChanges { files: LessonFile[]; removeFileIds: string[] }
export interface LessonInput extends FileChanges { title: string; description: string; deadline: Date | null }
export interface SubmissionInput extends FileChanges { answer: string }
export interface GradeInput { score: number | null; revision: number; comment?: string | null }

@Injectable()
export class ModuleLessons {
  constructor(
    @Inject(DataSource) private readonly db: Pick<DataSource, 'query' | 'transaction'>,
    @Inject(SubjectModules) private readonly modules: Pick<SubjectModules, 'requireAction'>,
  ) {}

  /** Lists lessons for the module's current participants and managers. */
  async list(actorId: string, moduleId: string): Promise<{ canManage: boolean; lessons: LessonSummary[] }> {
    const { canManage } = await this.scope(actorId, moduleId);
    const lessons: LessonSummary[] = await this.db.query(
      'SELECT id, title, deadline FROM module_lessons WHERE module_id=$1 ORDER BY created_at, id', [moduleId],
    );
    return { canManage, lessons };
  }

  /** Reads a lesson with materials, the learner's own work and the teacher's submissions table. */
  async get(actorId: string, moduleId: string, lessonId: string) {
    const { canManage, learner } = await this.scope(actorId, moduleId);
    const { beforeDeadline, ...lesson } = await findLesson(this.db, moduleId, lessonId);
    const files: Attachment[] = await this.db.query(
      'SELECT id, name FROM lesson_files WHERE lesson_id=$1 AND submission_id IS NULL ORDER BY name,id', [lessonId],
    );
    const submissions: Submission[] = await this.db.query(
      `SELECT s.id, s.student_id AS "studentId", u.full_name AS "studentName", s.answer, s.score, s.grade_comment AS "gradeComment", s.revision,
         s.submitted_at AS "submittedAt", COALESCE((
           SELECT jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name) ORDER BY f.name,f.id)
           FROM lesson_files f WHERE f.lesson_id=s.lesson_id AND f.submission_id=s.id
         ), '[]') AS files
       FROM lesson_submissions s JOIN users u ON u.id=s.student_id
       WHERE s.lesson_id=$1 AND ($2 OR s.student_id=$3) ORDER BY s.submitted_at DESC,s.id`,
      [lessonId, canManage, actorId],
    );
    return {
      ...lesson, files, canManage, canSubmit: learner && beforeDeadline,
      submission: learner ? submissions.find(({ studentId }) => studentId === actorId) ?? null : null,
      submissions: canManage ? submissions : null,
    };
  }

  /** Creates a lesson and its materials in one transaction. */
  async create(actorId: string, moduleId: string, input: LessonInput): Promise<{ id: string }> {
    return auditMutation(this.db, { actorId, action: 'lesson.created', objectType: 'lesson', relatedId: moduleId }, async tx => {
      await lockModuleForLesson(tx, actorId, moduleId);
      await this.modules.requireAction(actorId, moduleId, { type: 'manageHomework' }, tx);
      const [lesson]: { id: string }[] = await tx.query(
        'INSERT INTO module_lessons (module_id,title,description,deadline) VALUES ($1,$2,$3,$4) RETURNING id',
        [moduleId, input.title, input.description, input.deadline],
      );
      await updateFiles(tx, lesson.id, null, input);
      return lesson;
    }, ({ id }) => ({ objectId: id }));
  }

  /** Updates lesson details and attachments for the module's teacher or staff. */
  async update(actorId: string, moduleId: string, lessonId: string, input: LessonInput): Promise<void> {
    await auditMutation(this.db, { actorId, action: 'lesson.updated', objectType: 'lesson', objectId: lessonId, relatedId: moduleId }, async tx => {
      await lockModuleForLesson(tx, actorId, moduleId);
      await this.modules.requireAction(actorId, moduleId, { type: 'manageHomework' }, tx);
      await findLesson(tx, moduleId, lessonId, true);
      await tx.query('UPDATE module_lessons SET title=$2,description=$3,deadline=$4 WHERE id=$1',
        [lessonId, input.title, input.description, input.deadline]);
      await updateFiles(tx, lessonId, null, input);
    });
  }

  /** Creates or revises the learner's own submission before the deadline. */
  async submit(actorId: string, moduleId: string, lessonId: string, input: SubmissionInput): Promise<void> {
    await auditMutation(this.db, { actorId, action: 'lesson.submitted', objectType: 'lesson', objectId: lessonId, relatedId: moduleId }, async tx => {
      await lockModuleForLesson(tx, actorId, moduleId);
      await this.modules.requireAction(actorId, moduleId, {
        type: 'submitHomework', assignment: { id: lessonId, moduleId, assignedToActor: true },
      }, tx);
      if (!await activeLearner(tx, actorId)) throw new ForbiddenException();
      const lesson = await findLesson(tx, moduleId, lessonId, true);
      if (!lesson.beforeDeadline) throw new ConflictException('Срок сдачи истёк');
      const [submission]: { id: string }[] = await tx.query(
        `INSERT INTO lesson_submissions (lesson_id,student_id,answer) VALUES ($1,$2,$3)
         ON CONFLICT (lesson_id,student_id) DO UPDATE SET answer=EXCLUDED.answer, submitted_at=clock_timestamp(),
           revision=lesson_submissions.revision+1, score=NULL, grade_comment=NULL RETURNING id`,
        [lessonId, actorId, input.answer],
      );
      const fileCount = await updateFiles(tx, lessonId, submission.id, input);
      if (!input.answer.trim() && !fileCount) throw new BadRequestException('Добавьте текст ответа или файл');
    });
  }

  /** Records the grade and comment for the revision the teacher reviewed. */
  async grade(actorId: string, moduleId: string, lessonId: string, submissionId: string, input: GradeInput): Promise<void> {
    await auditMutation(this.db, { actorId, action: 'lesson.graded', objectType: 'lesson', objectId: lessonId, relatedId: submissionId }, async tx => {
      await lockModuleForLesson(tx, actorId, moduleId);
      await this.modules.requireAction(actorId, moduleId, { type: 'manageHomework' }, tx);
      await findLesson(tx, moduleId, lessonId, true);
      const [submission]: Pick<Submission, 'revision' | 'gradeComment'>[] = await tx.query(
        'SELECT revision, grade_comment AS "gradeComment" FROM lesson_submissions WHERE lesson_id=$1 AND id=$2', [lessonId, submissionId],
      );
      if (!submission) throw new NotFoundException();
      if (submission.revision !== input.revision) throw new ConflictException('Ученик обновил ответ. Откройте новую версию.');
      const comment = input.comment === undefined ? submission.gradeComment : input.comment;
      await tx.query('UPDATE lesson_submissions SET score=$2, grade_comment=$3 WHERE id=$1',
        [submissionId, input.score, input.score === null ? null : comment]);
    });
  }

  /** Reads attachment bytes after checking both the module and submission scope. */
  async download(actorId: string, moduleId: string, lessonId: string, fileId: string): Promise<LessonFile> {
    const { canManage } = await this.scope(actorId, moduleId);
    await findLesson(this.db, moduleId, lessonId);
    const [file]: { studentId: string | null }[] = await this.db.query(
      `SELECT s.student_id AS "studentId" FROM lesson_files f LEFT JOIN lesson_submissions s ON s.id=f.submission_id
       WHERE f.lesson_id=$1 AND f.id=$2`, [lessonId, fileId],
    );
    if (!file) throw new NotFoundException();
    if (file.studentId && !canManage && file.studentId !== actorId) throw new ForbiddenException();
    const [attachment]: LessonFile[] = await this.db.query(
      'SELECT name, bytes FROM lesson_files WHERE lesson_id=$1 AND id=$2', [lessonId, fileId],
    );
    if (!attachment) throw new NotFoundException();
    return attachment;
  }

  private async scope(actorId: string, moduleId: string) {
    const module = await this.modules.requireAction(actorId, moduleId, { type: 'readMaterials' });
    const roles = await activeRoles(this.db, actorId);
    const canManage = canChooseModuleTeacher({ id: actorId, roles }, module.teacher.id);
    let learner = roles.includes('student') && await activeLearner(this.db, actorId);
    if (canManage && learner) {
      learner = await this.modules.requireAction(actorId, moduleId, {
        type: 'submitHomework', assignment: { id: moduleId, moduleId, assignedToActor: true },
      }).then(() => true, (error: unknown) => {
        if (error instanceof ForbiddenException) return false;
        throw error;
      });
    }
    if (!canManage && !learner) throw new ForbiddenException();
    return { canManage, learner };
  }
}

async function lockModuleForLesson(db: Queries, actorId: string, moduleId: string): Promise<void> {
  await lockAccounts(db, actorId);
  const rows: unknown[] = await db.query('SELECT id FROM subject_modules WHERE id=$1 FOR SHARE', [moduleId]);
  if (!rows.length) throw new NotFoundException();
}

async function findLesson(db: Queries, moduleId: string, lessonId: string, lock = false): Promise<Lesson> {
  const [lesson]: Lesson[] = await db.query(
    `SELECT id,title,description,deadline,(deadline IS NULL OR deadline > clock_timestamp()) AS "beforeDeadline"
     FROM module_lessons WHERE module_id=$1 AND id=$2 ${lock ? 'FOR UPDATE' : ''}`, [moduleId, lessonId],
  );
  if (!lesson) throw new NotFoundException();
  return lesson;
}

async function activeLearner(db: Queries, actorId: string): Promise<boolean> {
  const rows: unknown[] = await db.query('SELECT 1 FROM users WHERE id=$1 AND student_archived_at IS NULL', [actorId]);
  return rows.length > 0;
}

async function updateFiles(db: Queries, lessonId: string, submissionId: string | null, changes: FileChanges): Promise<number> {
  const scope = [lessonId, submissionId];
  if (changes.removeFileIds.length) {
    await db.query(
      'DELETE FROM lesson_files WHERE lesson_id=$1 AND submission_id IS NOT DISTINCT FROM $2::uuid AND id=ANY($3::uuid[])',
      [...scope, changes.removeFileIds],
    );
  }
  const [{ count }]: { count: number }[] = await db.query(
    'SELECT count(*)::int AS count FROM lesson_files WHERE lesson_id=$1 AND submission_id IS NOT DISTINCT FROM $2::uuid', scope,
  );
  if (count + changes.files.length > 5) throw new BadRequestException('Можно прикрепить не более пяти файлов');
  for (const { name, bytes } of changes.files) {
    await db.query('INSERT INTO lesson_files (lesson_id,submission_id,name,bytes) VALUES ($1,$2,$3,$4)', [...scope, name, bytes]);
  }
  return count + changes.files.length;
}
