import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { requestAccount, requestAuth, requestWithSession } from './auth-api.ts';
import { isSessionOriginAllowed } from './session-origin.ts';

test('sends registration fields and recognizes pending status', async () => {
  let sent: RequestInit | undefined;
  const result = await requestAuth('http://localhost:3001', 'register', { email: 'a@example.com', fullName: 'Иван', password: 'Example123', role: 'parent', code: 'CODE', consent: true }, async (_url, init) => { sent = init; return new Response('{"status":"pending"}', { status: 201 }); });
  assert.equal(result.kind, 'pending');
  assert.equal(JSON.parse(String(sent?.body)).role, 'parent');
});
test('recognizes login token without returning an invalid token', async () => {
  const refreshToken = `10000000-0000-4000-8000-000000000001.${'A'.repeat(43)}`;
  const ok = await requestAuth('http://localhost:3001', 'login', { email: 'a@example.com', password: 'Example123' }, async () => Response.json({ accessToken: 'a.b.c', refreshToken }));
  assert.deepEqual(ok, { kind: 'authenticated', accessToken: 'a.b.c', refreshToken });
  const incomplete = await requestAuth('http://localhost:3001', 'login', {}, async () => Response.json({ accessToken: 'a.b.c' }));
  assert.equal(incomplete.kind, 'error');
  const bad = await requestAuth('http://localhost:3001', 'login', {}, async () => new Response('{}', { status: 200 }));
  assert.equal(bad.kind, 'error');
});

test('retries the protected request with the rotated access token', async () => {
  const refreshToken = `10000000-0000-4000-8000-000000000001.${'A'.repeat(43)}`;
  const rotated = { kind: 'authenticated', accessToken: 'd.e.f', refreshToken: refreshToken.replaceAll('A', 'B') };
  const calls: string[] = [];
  const stored: object[] = [];
  const result = await requestAccount('http://localhost:3001', { accessToken: 'a.b.c', refreshToken }, async (url, init) => {
    if (url.endsWith('/refresh')) {
      calls.push('refresh');
      assert.deepEqual(JSON.parse(String(init.body)), { refreshToken });
      return Response.json(rotated);
    }
    const bearer = new Headers(init.headers).get('authorization');
    calls.push(String(bearer));
    if (bearer === 'Bearer a.b.c') return new Response(null, { status: 401 });
    assert.deepEqual(stored, [rotated]);
    if (url.endsWith('/users')) {
      assert.equal(init.method, 'HEAD');
      return new Response(null, { status: 200 });
    }
    if (url.endsWith('/audit')) {
      assert.equal(init.method, 'HEAD');
      return new Response(null, { status: 403 });
    }
    if (url.endsWith('/students')) {
      assert.equal(init.method, 'HEAD');
      return new Response(null, { status: 200 });
    }
    if (url.endsWith('/students/modules/access')) {
      assert.equal(init.method, 'HEAD');
      return new Response(null, { status: 403 });
    }
    if (url.endsWith('/modules')) {
      assert.equal(init.method, 'HEAD');
      return new Response(null, { status: 200 });
    }
    if (url.endsWith('/classes')) {
      assert.equal(init.method, 'HEAD');
      return new Response(null, { status: 200 });
    }
    if (url.endsWith('/registration-requests')) {
      assert.equal(init.method, 'HEAD');
      return new Response(null, { status: 200 });
    }
    return Response.json({ code: 'A'.repeat(32) });
  }, (tokens) => stored.push(tokens));
  assert.deepEqual(calls, ['Bearer a.b.c', 'refresh', ...Array(8).fill('Bearer d.e.f')]);
  assert.deepEqual(result, { kind: 'account', code: 'A'.repeat(32), canAccessUserRegistry: true, canAccessAudit: false, canAccessStudents: true, canAccessStudentModules: false, canAccessModules: true, canAccessGroups: true, canReviewRegistrations: true });
});

test('a rejected refresh does not overwrite cookies from a competing request', async () => {
  const result = await requestAccount('http://localhost:3001', { refreshToken: 'stale' }, async () => new Response(null, { status: 401 }), () => assert.fail('Cookies must remain untouched'));
  assert.deepEqual(result, { kind: 'expired' });
});

test('cookie operations require an exact same origin including scheme and port', () => {
  assert.equal(isSessionOriginAllowed('https://tutor.test', 'tutor.test', true), true);
  assert.equal(isSessionOriginAllowed('http://localhost:3000', 'localhost:3000', false), true);
  for (const origin of [null, 'null', 'https://other.tutor.test', 'http://tutor.test', 'https://tutor.test:444']) {
    assert.equal(isSessionOriginAllowed(origin, 'tutor.test', true), false);
  }
  assert.equal(isSessionOriginAllowed('https://tutor.test', null, true), false);
});
test('maps API failures and network errors to safe messages', async () => {
  for (const status of [400, 401, 409, 429, 500]) {
    const response = await requestAuth('http://localhost:3001', 'login', {}, async () => new Response('{"message":"secret detail"}', { status }));
    assert.equal(response.kind, 'error');
    if (response.kind === 'error') assert.ok(!response.message.includes('secret detail'));
  }
  const response = await requestAuth('http://localhost:3001', 'register', {}, async () => { throw new Error('offline'); });
  assert.equal(response.kind, 'error');
});

test('does not rotate a valid session when the API denies an administrative action', async () => {
  const result = await requestWithSession('http://localhost:3001', { accessToken: 'a.b.c' }, async (url, init) => {
    assert.equal(url, 'http://localhost:3001/users/example/block');
    assert.equal(init.method, 'PUT');
    return new Response(null, { status: 403 });
  }, () => assert.fail('Cookies must remain untouched'), '/users/example/block', { method: 'PUT' });
  assert.equal(result.kind, 'response');
  if (result.kind === 'response') assert.equal(result.response.status, 403);
});

test('independently checks access to the registry and audit journal', async () => {
  const result = await requestAccount('http://localhost:3001', { accessToken: 'a.b.c' }, async (url, init) => {
    if (url.endsWith('/auth/me/code')) return Response.json({ code: 'A'.repeat(32) });
    assert.equal(init.method, 'HEAD');
    if (url === 'http://localhost:3001/audit') return new Response(null, { status: 200 });
    if (url === 'http://localhost:3001/students/modules/access') return new Response(null, { status: 200 });
    assert.ok(['/users', '/students', '/modules', '/classes', '/registration-requests'].includes(new URL(url).pathname));
    return new Response(null, { status: 403 });
  }, () => assert.fail('Cookies must remain untouched'));
  assert.deepEqual(result, { kind: 'account', code: 'A'.repeat(32), canAccessUserRegistry: false, canAccessAudit: true, canAccessStudents: false, canAccessStudentModules: true, canAccessModules: false, canAccessGroups: false, canReviewRegistrations: false });
});
