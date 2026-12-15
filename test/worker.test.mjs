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
    list: async ({ prefix }) => ({ keys: [...m.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }),
  };
};
const claim = async (env) => (await (await worker.fetch(req('/api/claim', { method: 'POST' }), env)).json()).token;
const user = (env, token) => JSON.parse(env.KV.m.get(`user:${token}`));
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

test('anyone can join with their own token; the API needs a known token', async () => {
  const env = { KV: fakeKV() };
  const a = await claim(env), b = await claim(env);
  assert.ok(a && b && a !== b);
  assert.equal((await worker.fetch(req('/api/check'), env)).status, 401);
  assert.equal((await worker.fetch(req('/api/check', { token: 'wrong' }), env)).status, 401);
  assert.equal((await worker.fetch(req('/api/check', { token: a }), env)).status, 200);
  assert.equal((await worker.fetch(req('/api/check', { token: b }), env)).status, 200);
});

test('the single-user owner keeps working: old token, key and subscription move to their account', async () => {
  const env = { KV: fakeKV() };
  env.KV.m.set('token', 'owner');
  env.KV.m.set('gemini_key', 'AIzaOwner');
  env.KV.m.set('sub', JSON.stringify({ endpoint: 'https://web.push.apple.com/o', contact: 'https://x' }));
  const res = await worker.fetch(req('/api/check', { token: 'owner' }), env);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).hasKey, true);
  assert.deepEqual(user(env, 'owner'), { key: 'AIzaOwner', sub: { endpoint: 'https://web.push.apple.com/o', contact: 'https://x' } });
  for (const k of ['token', 'gemini_key', 'sub']) assert.equal(env.KV.m.has(k), false, `${k} cleaned up`);
  assert.equal((await worker.fetch(req('/api/check', { token: 'someone-else' }), env)).status, 401);
});

test('the owner still gets the first reminder even if they have not opened the app since the update', async () => {
  const env = { KV: fakeKV() };
  env.KV.m.set('token', 'owner');
  env.KV.m.set('sub', JSON.stringify({ endpoint: 'https://web.push.apple.com/o' }));
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => (calls.push(url), new Response(null, { status: 201 }));
  try {
    await worker.scheduled({ cron: '30 4 * * *' }, env);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.deepEqual(calls, ['https://web.push.apple.com/o']);
});

test('reminders are per person: only the one who did not log gets a push; 410 drops only theirs', async () => {
  const env = { KV: fakeKV() };
  const a = await claim(env), b = await claim(env);
  const sub = (token, endpoint) => worker.fetch(req('/api/subscribe', { token, body: { subscription: { endpoint } } }), env);
  await sub(a, 'https://web.push.apple.com/a');
  await sub(b, 'https://web.push.apple.com/b');
  await claim(env); // a third person who never turned notifications on

  const calls = [];
  const realFetch = globalThis.fetch;
  let status = 201;
  globalThis.fetch = async (url, init) => (calls.push({ url, init }), new Response(null, { status }));
  try {
    await worker.fetch(req('/api/log', { token: a, body: { date: kstDate(), slot: 'lunch' } }), env);
    await worker.scheduled({ cron: '30 4 * * *' }, env);
    assert.deepEqual(calls.map((c) => c.url), ['https://web.push.apple.com/b'], 'a logged lunch → only b');
    assert.match(calls[0].init.headers.Authorization, /^vapid t=.+, k=.+$/);

    calls.length = 0;
    status = 410;
    await worker.fetch(req('/api/log', { token: a, body: { date: kstDate(), slot: 'dinner' } }), env);
    await worker.scheduled({ cron: '30 10 * * *' }, env);
    assert.deepEqual(calls.map((c) => c.url), ['https://web.push.apple.com/b']);
    assert.equal(user(env, b).sub, undefined, 'gone subscription removed');
    assert.equal(user(env, a).sub.endpoint, 'https://web.push.apple.com/a', 'others untouched');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('gemini key: rejected when invalid or model missing, stored per person when valid', async () => {
  const env = { KV: fakeKV(), GEMINI_MODEL: 'm' };
  const token = await claim(env);
  const other = await claim(env);
  const realFetch = globalThis.fetch;
  const save = (key) => worker.fetch(req('/api/gemini-key', { token, body: { key } }), env);
  try {
    globalThis.fetch = async () => new Response('{}', { status: 400 });
    assert.equal((await save('bad')).status, 400);
    globalThis.fetch = async () => new Response('{}', { status: 404 });
    assert.match((await (await save('ok')).json()).error, /모델 m/);
    assert.equal(user(env, token).key, undefined);

    let seenKey;
    globalThis.fetch = async (url, init) => ((seenKey = init.headers['x-goog-api-key']), new Response('{}'));
    assert.equal((await save('  AIzaGood ')).status, 200);
    assert.equal(seenKey, 'AIzaGood');
    assert.equal(user(env, token).key, 'AIzaGood');
    assert.equal((await (await worker.fetch(req('/api/check', { token }), env)).json()).hasKey, true);
    assert.equal((await (await worker.fetch(req('/api/check', { token: other }), env)).json()).hasKey, false, "someone else's key is never shared");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('quota errors say which limit was hit and how long to wait', async () => {
  const env = { KV: fakeKV(), GEMINI_MODEL: 'm' };
  const token = await claim(env);
  env.KV.m.set(`user:${token}`, JSON.stringify({ key: 'k' }));
  const quota = (quotaId, retryDelay) => Response.json({ error: { code: 429, message: 'You exceeded your current quota', details: [
    { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId }] },
    { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay },
  ] } }, { status: 429 });
  const ask = async () => { const r = await worker.fetch(req('/api/ai', { token, body: { prompt: 'p' } }), env); return [r.status, await r.json()]; };
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => quota('GenerateRequestsPerDayPerProjectPerModel-FreeTier', '39s');
    const [status, day] = await ask();
    assert.equal(status, 429);
    assert.equal(day.quota, 'day');
    globalThis.fetch = async () => quota('GenerateRequestsPerMinutePerProjectPerModel-FreeTier', '12.4s');
    const [, minute] = await ask();
    assert.equal(minute.quota, 'minute');
    assert.equal(minute.retryAfter, 13);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('ai route uses only the caller\'s own key, passes Gemini JSON through and reports errors', async () => {
  const env = { KV: fakeKV(), GEMINI_MODEL: 'm' };
  const token = await claim(env);
  const keyless = await claim(env);
  env.KV.m.set(`user:${token}`, JSON.stringify({ key: 'k-own' }));
  const noKey = await worker.fetch(req('/api/ai', { token: keyless, body: { prompt: 'p' } }), env);
  assert.match((await noKey.json()).error, /AI 키/);
  const realFetch = globalThis.fetch;
  try {
    const answer = { foods: [{ name: '김밥', kcal: 480 }], advice: '저녁은 가볍게', exercise: '20분 걷기' };
    let seenKey;
    globalThis.fetch = async (url, init) => ((seenKey = init.headers['x-goog-api-key']), Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] } }] }));
    const ok = await worker.fetch(req('/api/ai', { token, body: { prompt: 'p', image: 'AAAA' } }), env);
    assert.deepEqual(await ok.json(), answer);
    assert.equal(seenKey, 'k-own');

    globalThis.fetch = async () => Response.json({ error: { message: 'backend error' } }, { status: 500 });
    const bad = await worker.fetch(req('/api/ai', { token, body: { prompt: 'p' } }), env);
    assert.equal(bad.status, 502);
    assert.equal((await bad.json()).error, 'backend error');

    // Google overloaded ("experiencing high demand"): flagged busy so the app retries by itself.
    globalThis.fetch = async () => Response.json({ error: { code: 503, message: 'This model is currently experiencing high demand.', status: 'UNAVAILABLE' } }, { status: 503 });
    const busy = await worker.fetch(req('/api/ai', { token, body: { prompt: 'p' } }), env);
    assert.equal(busy.status, 503);
    assert.equal((await busy.json()).busy, true);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('a slow or overloaded Gemini model hands over to the lighter one', async () => {
  const env = { KV: fakeKV(), GEMINI_MODEL: 'main', GEMINI_BACKUP_MODEL: 'lite' };
  const token = await claim(env);
  env.KV.m.set(`user:${token}`, JSON.stringify({ key: 'k' }));
  const answer = { foods: [], advice: 'a', exercise: 'e' };
  const good = () => Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] } }] });
  const overloaded = () => Response.json({ error: { message: 'high demand' } }, { status: 503 });
  const realFetch = globalThis.fetch;
  const ask = async (main, lite) => {
    const models = [];
    globalThis.fetch = async (url, init) => {
      const model = url.match(/models\/(\w+):/)[1];
      models.push(model);
      assert.equal(JSON.parse(init.body).generationConfig.thinkingConfig.thinkingLevel, 'low');
      assert.ok(init.signal, 'every call has a time limit');
      return model === 'main' ? main() : lite();
    };
    const r = await worker.fetch(req('/api/ai', { token, body: { prompt: 'p' } }), env);
    return [models.join(), r.status, await r.json()];
  };
  try {
    assert.deepEqual(await ask(good, good), ['main', 200, answer]);
    assert.deepEqual(await ask(overloaded, good), ['main,lite', 200, answer]);
    assert.deepEqual(await ask(() => { throw new DOMException('timed out', 'TimeoutError'); }, good), ['main,lite', 200, answer]);
    // The backup's own limits must not be reported as the user's daily quota: that would block the app until tomorrow.
    const [, status, body] = await ask(overloaded, () => Response.json({ error: { message: 'quota' } }, { status: 429 }));
    assert.equal(status, 503);
    assert.equal(body.busy, true);
    assert.equal(body.quota, undefined);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('Cloudflare KV daily limit comes back as quota "server", other errors still throw', async () => {
  const env = { KV: fakeKV() };
  const token = await claim(env);
  env.KV.put = async () => { throw new Error('KV put() limit exceeded for the day.'); };
  const res = await worker.fetch(req('/api/log', { token, body: { date: '2026-12-14', slot: 'lunch' } }), env);
  assert.equal(res.status, 503);
  assert.equal((await res.json()).quota, 'server');
  env.KV.put = async () => { throw new Error('boom'); };
  await assert.rejects(worker.fetch(req('/api/log', { token, body: { date: '2026-12-14', slot: 'lunch' } }), env), /boom/);
});
