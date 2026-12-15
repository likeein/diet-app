// One Worker: serves public/ (static assets), /api/* for the app, and the meal-reminder crons.
const LUNCH_CRON = '30 4 * * *'; // 13:30 KST; dinner cron is '30 10 * * *' (19:30 KST), see wrangler.toml

const FOOD_SCHEMA = {
  type: 'OBJECT',
  properties: {
    foods: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          name: { type: 'STRING' },
          kcal: { type: 'INTEGER' },
          protein: { type: 'INTEGER' },
          carbs: { type: 'INTEGER' },
          fat: { type: 'INTEGER' },
        },
        required: ['name', 'kcal', 'protein', 'carbs', 'fat'],
      },
    },
    advice: { type: 'STRING' },
    exercise: { type: 'STRING' },
  },
  required: ['foods', 'advice', 'exercise'],
};

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });

const b64u = (buf) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// shortcut: Korea time hardcoded (UTC+9), change here and in the crons if you move timezones
export const kstDate = (ms = Date.now()) => new Date(ms + 9 * 3600e3).toISOString().slice(0, 10);

async function vapidKeys(env) {
  let keys = await env.KV.get('vapid', 'json');
  if (!keys) {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    keys = {
      priv: await crypto.subtle.exportKey('jwk', pair.privateKey),
      pub: b64u(await crypto.subtle.exportKey('raw', pair.publicKey)),
    };
    await env.KV.put('vapid', JSON.stringify(keys));
  }
  return keys;
}

export async function vapidAuth(endpoint, keys, sub) {
  const enc = (o) => b64u(new TextEncoder().encode(JSON.stringify(o)));
  const claims = { aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub };
  const unsigned = `${enc({ typ: 'JWT', alg: 'ES256' })}.${enc(claims)}`;
  const key = await crypto.subtle.importKey('jwk', keys.priv, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(unsigned));
  return `vapid t=${unsigned}.${b64u(sig)}, k=${keys.pub}`;
}

// Each person is `user:<token>` → { key?: Gemini key, sub?: push subscription }. Anyone can join; nobody shares a key.
const userKey = (token) => `user:${token}`;
const saveUser = (env, token, user) => env.KV.put(userKey(token), JSON.stringify(user));

// Before multi-user there was one `token`, `gemini_key` and `sub`; the first request with that token moves them over.
async function loadUser(env, token) {
  if (!token) return null;
  const user = await env.KV.get(userKey(token), 'json');
  if (user || token !== (await env.KV.get('token'))) return user;
  const moved = {};
  const key = await env.KV.get('gemini_key');
  const sub = await env.KV.get('sub', 'json');
  if (key) moved.key = key;
  if (sub) moved.sub = sub;
  await saveUser(env, token, moved);
  await Promise.all(['token', 'gemini_key', 'sub'].map((k) => env.KV.delete(k)));
  return moved;
}

// Empty-payload push: no encryption needed; the service worker picks the text itself.
async function sendPush(env, token, user) {
  const sub = user.sub;
  if (!sub) return 'no-subscription';
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers: { Authorization: await vapidAuth(sub.endpoint, await vapidKeys(env), sub.contact), TTL: '3600', Urgency: 'high' },
  });
  if (res.status === 404 || res.status === 410) { // subscription gone; that person must re-enable
    delete user.sub;
    await saveUser(env, token, user);
  }
  return res.status;
}

const GEMINI = 'https://generativelanguage.googleapis.com/v1beta/models';

// Checks the key and that the configured model still exists, then stores the key server-side only.
async function saveGeminiKey(env, token, user, raw) {
  const key = String(raw || '').trim();
  if (!key) return json({ error: '키를 입력해 주세요' }, 400);
  const res = await fetch(`${GEMINI}/${env.GEMINI_MODEL}`, { headers: { 'x-goog-api-key': key } });
  if (!res.ok) {
    const detail = (await res.json().catch(() => ({}))).error?.message || '';
    console.log('gemini key check failed', res.status, detail); // never logs the key itself
    if (res.status === 404) return json({ error: `모델 ${env.GEMINI_MODEL}을 찾지 못했어요. wrangler.toml의 GEMINI_MODEL을 바꿔야 해요.` }, 400);
    return json({ error: `Google이 키를 거절했어요 (${res.status}): ${detail}` }, 400);
  }
  await saveUser(env, token, { ...user, key });
  return json({ ok: true });
}

const AI_WAIT = 20_000; // ms per model
async function callGemini(model, key, parts) {
  const started = Date.now();
  let status = 503; // no answer in time counts as overloaded
  let data = {};
  try {
    const res = await fetch(`${GEMINI}/${model}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      signal: AbortSignal.timeout(AI_WAIT),
      body: JSON.stringify({
        contents: [{ parts }],
        // low: estimating calories needs little reasoning, and the default (medium) is much slower.
        generationConfig: { responseMimeType: 'application/json', responseSchema: FOOD_SCHEMA, thinkingConfig: { thinkingLevel: 'low' } },
      }),
    });
    data = await res.json();
    status = res.status;
  } catch (err) {
    data = { error: { message: err.message } };
  }
  // Timing only: never the prompt, photo, answer or key.
  console.log('gemini', model, data.modelVersion || '', status, `${Date.now() - started}ms`, 'thinking', data.usageMetadata?.thoughtsTokenCount || 0);
  return { status, data };
}

async function askGemini(env, key, { prompt, image }) {
  if (!key) return json({ error: '설정 → AI 키에서 Gemini 키를 먼저 등록해 주세요' }, 400);
  const parts = [{ text: prompt }];
  if (image) parts.unshift({ inline_data: { mime_type: 'image/jpeg', data: image } });
  let { status, data } = await callGemini(env.GEMINI_MODEL, key, parts);
  if (status === 503) { // overloaded or too slow: the lighter model answers instead
    const backup = await callGemini(env.GEMINI_BACKUP_MODEL, key, parts);
    if (backup.status === 200) ({ status, data } = backup);
  }
  if (status === 429) {
    // Free-tier limits: per minute (wait seconds) or per day (wait until midnight Pacific). The app shows which.
    const details = data.error?.details || [];
    const perDay = details.some((d) => d.violations?.some((v) => /PerDay/i.test(v.quotaId || '')));
    const wait = Math.ceil(parseFloat(details.find((d) => d.retryDelay)?.retryDelay) || 60);
    return json({ error: data.error?.message || 'quota', quota: perDay ? 'day' : 'minute', retryAfter: wait }, 429);
  }
  // "This model is currently experiencing high demand": Google is briefly overloaded, the app retries by itself.
  if (status === 503) return json({ error: data.error?.message || 'overloaded', busy: true }, 503);
  const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (status !== 200 || !text) return json({ error: data.error?.message || `Gemini 오류 (${status})` }, 502);
  try {
    return json(JSON.parse(text));
  } catch {
    return json({ error: 'AI 응답을 읽지 못했어요' }, 502);
  }
}

async function handleApi(request, env) {
  const path = new URL(request.url).pathname;

  if (path === '/api/claim' && request.method === 'POST') {
    // shortcut: open sign-up with no rate limit; add one if strangers start filling KV (free plan: 1,000 writes/day)
    const fresh = crypto.randomUUID();
    await saveUser(env, fresh, {});
    return json({ token: fresh });
  }
  const token = request.headers.get('x-token');
  const user = await loadUser(env, token);
  if (!user) return json({ error: 'unauthorized' }, 401);

  const body = request.method === 'POST' ? await request.json().catch(() => ({})) : {};
  switch (path) {
    case '/api/check':
      return json({ ok: true, hasKey: !!user.key });
    case '/api/gemini-key':
      return saveGeminiKey(env, token, user, body.key);
    case '/api/vapid':
      return json({ key: (await vapidKeys(env)).pub });
    case '/api/subscribe':
      if (!body.subscription?.endpoint) return json({ error: 'bad subscription' }, 400);
      // Apple requires a VAPID contact URL; the app's own origin avoids sending any personal email.
      await saveUser(env, token, { ...user, sub: { ...body.subscription, contact: new URL(request.url).origin } });
      return json({ ok: true });
    case '/api/log':
      if (!/^\d{4}-\d{2}-\d{2}$/.test(body.date) || !body.slot) return json({ error: 'bad log' }, 400);
      await env.KV.put(`log:${token}:${body.date}:${body.slot}`, '1', { expirationTtl: 3 * 86400 });
      return json({ ok: true });
    case '/api/ai':
      if (typeof body.prompt !== 'string') return json({ error: 'bad prompt' }, 400);
      return askGemini(env, user.key, body);
    case '/api/test-push':
      return json({ result: await sendPush(env, token, user) });
  }
  return json({ error: 'not found' }, 404);
}

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname.startsWith('/api/')) {
      try {
        return await handleApi(request, env);
      } catch (err) {
        // Free plan: KV allows 1,000 writes and 100,000 reads a day, then throws "... limit exceeded for the day".
        if (/limit exceeded/i.test(err.message)) return json({ error: err.message, quota: 'server' }, 503);
        throw err;
      }
    }
    return env.ASSETS ? env.ASSETS.fetch(request) : new Response('Not found', { status: 404 });
  },
  async scheduled(event, env) {
    const slot = event.cron === LUNCH_CRON ? 'lunch' : 'dinner';
    const legacy = await env.KV.get('token');
    if (legacy) await loadUser(env, legacy); // the owner may not open the app before the first reminder
    // shortcut: reads every user each run (one list page = 1,000 people); fine for friends, page through `cursor` beyond that
    const { keys } = await env.KV.list({ prefix: 'user:' });
    for (const { name } of keys) {
      const token = name.slice(5);
      const user = await env.KV.get(name, 'json');
      if (!user?.sub || (await env.KV.get(`log:${token}:${kstDate()}:${slot}`))) continue;
      try {
        await sendPush(env, token, user);
      } catch (err) {
        console.log('push failed', err.message); // one bad subscription must not stop everyone else's reminder
      }
    }
  },
};
