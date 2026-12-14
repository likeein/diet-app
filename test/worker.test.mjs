import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { kstDate, vapidAuth } from '../src/worker.js';

const fakeKV = () => {
  const m = new Map();
  return {
    m,
    get: async (k, t) => (m.has(k) ? (t === 'json' ? JSON.parse(m.get(k)) : m.get(k)) : null),
    put: async (k, v) => void m.set(k, v),
    delete: async (k) => void m.delete(k),
  };
};
const req = (path, { token, body, method = body ? 'POST' : 'GET' } = {}) =>
  new Request(`https://diet.example.dev${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token && { 'x-token': token }) },
    body: body && JSON.stringify(body),
  });
const b64uDecode = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

test('kstDate rolls over at 15:00 UTC', () => {
  assert.equal(kstDate(Date.UTC(2026, 11, 14, 14, 59)), '2026-12-14');
  assert.equal(kstDate(Date.UTC(2026, 11, 14, 15, 0)), '2026-12-15');
});

test('VAPID JWT verifies with the public key and targets the push origin', async () => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const keys = {
    priv: await crypto.subtle.exportKey('jwk', pair.privateKey),
    pub: Buffer.from(await crypto.subtle.exportKey('raw', pair.publicKey)).toString('base64url'),
  };
  const auth = await vapidAuth('https://web.push.apple.com/abc', keys, 'https://diet.example.dev');
  const [, jwt, k] = auth.match(/^vapid t=(\S+), k=(\S+)$/);
  assert.equal(k, keys.pub);
  const [h, p, s] = jwt.split('.');
  assert.equal(JSON.parse(new TextDecoder().decode(b64uDecode(p))).aud, 'https://web.push.apple.com');
  const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pair.publicKey, b64uDecode(s), new TextEncoder().encode(`${h}.${p}`));
  assert.ok(ok);
});

test('claim works once; API needs the token', async () => {
  const env = { KV: fakeKV() };
  const first = await worker.fetch(req('/api/claim', { method: 'POST' }), env);
  const { token } = await first.json();
  assert.ok(token);
  assert.equal((await worker.fetch(req('/api/claim', { method: 'POST' }), env)).status, 403);
  assert.equal((await worker.fetch(req('/api/check'), env)).status, 401);
  assert.equal((await worker.fetch(req('/api/check', { token: 'wrong' }), env)).status, 401);
  assert.equal((await worker.fetch(req('/api/check', { token }), env)).status, 200);
});

test('reminder: skipped when meal logged, sent when not, 410 drops the subscription', async () => {
  const env = { KV: fakeKV() };
  const { token } = await (await worker.fetch(req('/api/claim', { method: 'POST' }), env)).json();
  await worker.fetch(req('/api/subscribe', { token, body: { subscription: { endpoint: 'https://web.push.apple.com/x' } } }), env);

  const calls = [];
  const realFetch = globalThis.fetch;
  let status = 201;
  globalThis.fetch = async (url, init) => (calls.push({ url, init }), new Response(null, { status }));
  try {
    await worker.fetch(req('/api/log', { token, body: { date: kstDate(), slot: 'lunch' } }), env);
    await worker.scheduled({ cron: '30 4 * * *' }, env);
    assert.equal(calls.length, 0, 'lunch logged → no push');

    await worker.scheduled({ cron: '30 10 * * *' }, env);
    assert.equal(calls.length, 1, 'dinner not logged → push');
    assert.match(calls[0].init.headers.Authorization, /^vapid t=.+, k=.+$/);

    status = 410;
    await worker.scheduled({ cron: '30 10 * * *' }, env);
    assert.equal(env.KV.m.has('sub'), false);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('gemini key: rejected when invalid or model missing, stored when valid', async () => {
  const env = { KV: fakeKV(), GEMINI_MODEL: 'm' };
  const { token } = await (await worker.fetch(req('/api/claim', { method: 'POST' }), env)).json();
  const realFetch = globalThis.fetch;
  const save = (key) => worker.fetch(req('/api/gemini-key', { token, body: { key } }), env);
  try {
    globalThis.fetch = async () => new Response('{}', { status: 400 });
    assert.equal((await save('bad')).status, 400);
    globalThis.fetch = async () => new Response('{}', { status: 404 });
    assert.match((await (await save('ok')).json()).error, /모델 m/);
    assert.equal(env.KV.m.has('gemini_key'), false);

    let seenKey;
    globalThis.fetch = async (url, init) => ((seenKey = init.headers['x-goog-api-key']), new Response('{}'));
    assert.equal((await save('  AIzaGood ')).status, 200);
    assert.equal(seenKey, 'AIzaGood');
    assert.equal(env.KV.m.get('gemini_key'), 'AIzaGood');
    assert.equal((await (await worker.fetch(req('/api/check', { token }), env)).json()).hasKey, true);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('ai route passes Gemini JSON through and reports errors', async () => {
  const env = { KV: fakeKV(), GEMINI_MODEL: 'm' };
  const { token } = await (await worker.fetch(req('/api/claim', { method: 'POST' }), env)).json();
  const noKey = await worker.fetch(req('/api/ai', { token, body: { prompt: 'p' } }), env);
  assert.match((await noKey.json()).error, /AI 키/);
  env.KV.m.set('gemini_key', 'k');
  const realFetch = globalThis.fetch;
  try {
    const answer = { foods: [{ name: '김밥', kcal: 480 }], advice: '저녁은 가볍게' };
    globalThis.fetch = async () => Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] } }] });
    const ok = await worker.fetch(req('/api/ai', { token, body: { prompt: 'p', image: 'AAAA' } }), env);
    assert.deepEqual(await ok.json(), answer);

    globalThis.fetch = async () => Response.json({ error: { message: 'quota' } }, { status: 429 });
    const bad = await worker.fetch(req('/api/ai', { token, body: { prompt: 'p' } }), env);
    assert.equal(bad.status, 502);
    assert.equal((await bad.json()).error, 'quota');
  } finally {
    globalThis.fetch = realFetch;
  }
});
