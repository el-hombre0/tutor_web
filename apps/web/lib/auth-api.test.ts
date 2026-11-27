import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { requestAuth } from './auth-api.ts';

test('sends registration fields and recognizes pending status', async () => {
  let sent: RequestInit | undefined;
  const result = await requestAuth('http://localhost:3001', 'register', { email: 'a@example.com', fullName: 'Иван', password: 'Example123', role: 'parent', code: 'CODE', consent: true }, async (_url, init) => { sent = init; return new Response('{"status":"pending"}', { status: 201 }); });
  assert.equal(result.kind, 'pending');
  assert.equal(JSON.parse(String(sent?.body)).role, 'parent');
});
test('recognizes login token without returning an invalid token', async () => {
  const ok = await requestAuth('http://localhost:3001', 'login', { email: 'a@example.com', password: 'Example123' }, async () => new Response('{"accessToken":"a.b.c"}', { status: 200 }));
  assert.deepEqual(ok, { kind: 'authenticated', accessToken: 'a.b.c' });
  const bad = await requestAuth('http://localhost:3001', 'login', {}, async () => new Response('{}', { status: 200 }));
  assert.equal(bad.kind, 'error');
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
