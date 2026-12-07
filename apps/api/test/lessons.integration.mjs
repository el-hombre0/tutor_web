import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';

/** Exercises lesson files, private homework and grading through HTTP. */
export async function checkLessons(api, moduleId, { tutor, admin, learner, peer, outsider }) {
  const path = `/modules/${moduleId}/lessons`;
  const future = new Date(Date.now() + 86400000).toISOString();
  await api.get(path).set(outsider).expect(403);
  assert.deepEqual((await api.get(path).set(learner).expect(200)).body, { canManage: false, lessons: [] });
  await api.post(path).set(learner).field('title', 'Чужой урок').expect(403);
  const { body: created } = await api.post(path).set(tutor)
    .field('title', 'Уравнения').field('description', '# Решите уравнение').field('deadline', future)
    .attach('files', Buffer.from('Reference document'), 'reference.txt').expect(201);
  const lesson = `${path}/${created.id}`;
  await api.get(`${path}/${randomUUID()}`).set(learner).expect(404);
  const { body: details } = await api.get(lesson).set(learner).expect(200);
  assert.equal(details.description, '# Решите уравнение');
  assert.equal(details.canSubmit, true);
  assert.equal(details.submissions, null);
  const reference = `${lesson}/files/${details.files[0].id}`;
  await api.get(reference).set(learner).expect('Content-Disposition', /attachment/).expect(200);
  await api.get(reference).set(outsider).expect(403);
  await api.patch(lesson).set(learner).field('title', 'Попытка правки').expect(403);
  await api.patch(lesson).set(admin).field('title', 'Квадратные уравнения').field('description', '**Задание**')
    .field('deadline', future).expect(204);
  await api.put(`${lesson}/submission`).set(learner).field('answer', '').expect(400);
  await api.put(`${lesson}/submission`).set(learner)
    .attach('files', Buffer.from('File answer'), 'answer.txt').expect(204);
  await api.put(`${lesson}/submission`).set(peer).field('answer', '**Текстовый ответ**').expect(204);
  const { body: teacherView } = await api.get(lesson).set(tutor).expect(200);
  assert.equal(teacherView.title, 'Квадратные уравнения');
  assert.equal(teacherView.submissions.length, 2);
  const submitted = teacherView.submissions.find(item => item.files.length > 0);
  const answerFile = `${lesson}/files/${submitted.files[0].id}`;
  await api.get(answerFile).set(peer).expect(403);
  await api.get(answerFile).set(tutor).expect(200);
  await api.get(answerFile).set(learner).expect(200);
  const grade = `${lesson}/submissions/${submitted.id}/grade`;
  const gradeComment = '  Хорошая работа.\nОбъясни последний шаг.  ';
  await api.put(grade).set(learner).send({ score: 9, revision: submitted.revision, comment: gradeComment }).expect(403);
  await api.put(grade).set(tutor).send({ score: 11, revision: submitted.revision }).expect(400);
  await api.put(grade).set(tutor).send({ score: 9, revision: submitted.revision, comment: 'А'.repeat(1001) }).expect(400);
  await api.put(grade).set(tutor).send({ score: 9, revision: submitted.revision, comment: gradeComment }).expect(204);
  const { body: graded } = await api.get(lesson).set(learner).expect(200);
  assert.equal(graded.submission.score, 9);
  assert.equal(graded.submission.gradeComment, gradeComment.trim());
  const { body: peerView } = await api.get(lesson).set(peer).expect(200);
  assert.equal(peerView.submission.score, null);
  assert.equal(peerView.submission.gradeComment, null);
  assert.equal(peerView.submissions, null);
  const { body: review } = await api.get(lesson).set(tutor).expect(200);
  assert.equal(review.submissions.find(work => work.id === submitted.id).gradeComment, gradeComment.trim());
  await api.put(grade).set(tutor).send({ score: 8, revision: submitted.revision }).expect(204);
  assert.equal((await api.get(lesson).set(learner).expect(200)).body.submission.gradeComment, gradeComment.trim());
  await api.put(grade).set(tutor).send({ score: null, revision: submitted.revision }).expect(204);
  const { body: cleared } = await api.get(lesson).set(learner).expect(200);
  assert.equal(cleared.submission.score, null);
  assert.equal(cleared.submission.gradeComment, null);
  await api.put(grade).set(tutor).send({ score: 9, revision: submitted.revision, comment: 'А'.repeat(1000) }).expect(204);
  assert.equal((await api.get(lesson).set(learner).expect(200)).body.submission.gradeComment, 'А'.repeat(1000));
  await api.put(`${lesson}/submission`).set(learner).field('answer', 'Исправлено').expect(204);
  await api.put(grade).set(tutor).send({ score: 10, revision: submitted.revision, comment: 'Устаревший отзыв' }).expect(409);
  const { body: revised } = await api.get(lesson).set(learner).expect(200);
  assert.equal(revised.submission.score, null);
  assert.equal(revised.submission.gradeComment, null);
  assert.equal(revised.submission.files[0].id, submitted.files[0].id);
  await api.patch(lesson).set(tutor).field('title', 'Квадратные уравнения')
    .field('deadline', new Date(Date.now() - 60000).toISOString()).field('removeFileIds', JSON.stringify([details.files[0].id])).expect(204);
  await api.put(`${lesson}/submission`).set(learner).field('answer', 'После срока').expect(409);
  await api.get(reference).set(learner).expect(404);
}
