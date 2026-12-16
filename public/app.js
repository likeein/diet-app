import {
  SLOTS, SLOT_NAMES, WATER_GOAL, newDay, normalizeDay, dailyTarget, dayKcal, entryKcal, buildPrompt, buildWeekPrompt,
  round1, dayStatus, summarize, dayMacros, proteinTarget, frequentFoods, lastMealAt, goalEta,
  nextQuotaReset, periodDay, pruneDay, monthsAgo, bmi,
} from './calc.js';
import { guideHtml, SHORTCUT_RUN_URL, AISTUDIO_KEY_URL } from './guides.js';
import { icon, THEMES, currentTheme, applyTheme } from './ui.js';

// ---------- storage (IndexedDB, one key-value store; photos stay as Blobs) ----------
const dbp = new Promise((resolve, reject) => {
  const r = indexedDB.open('diet', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('kv');
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});
const tx = (mode, fn) =>
  dbp.then((db) => new Promise((resolve, reject) => {
    const t = db.transaction('kv', mode);
    const req = fn(t.objectStore('kv'));
    t.oncomplete = () => resolve(req.result);
    t.onerror = () => reject(t.error);
  }));
const get = (k) => tx('readonly', (s) => s.get(k));
const put = (k, v) => tx('readwrite', (s) => s.put(v, k));
const allDays = async () => (await tx('readonly', (s) => s.getAll(IDBKeyRange.bound('day:', 'day:￿')))).map(normalizeDay);
const getDay = async (date) => normalizeDay((await get(`day:${date}`)) || newDay(date));
const saveDay = (day) => put(`day:${day.date}`, day);
const delKey = (k) => tx('readwrite', (s) => s.delete(k));
// Every read-modify-write of a day goes through this queue: several photos analysed at once
// would otherwise each save their own copy of the day and erase the others' results.
let dayQueue = Promise.resolve();
function editDay(date, fn) {
  const run = dayQueue.then(async () => {
    const day = await getDay(date);
    const out = await fn(day);
    await saveDay(day);
    return out;
  });
  dayQueue = run.catch(() => {});
  return run;
}

// ---------- helpers ----------
const $app = document.getElementById('app');
const $dialog = document.getElementById('dialog');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = (n) => Math.round(n).toLocaleString('ko-KR');
const fmt1 = (n) => round1(n).toLocaleString('ko-KR'); // single foods and meals show the decimal that was typed in
const today = () => new Date().toLocaleDateString('sv-SE'); // YYYY-MM-DD in local time
const nowHM = () => new Date().toTimeString().slice(0, 5);
const shiftDate = (date, n) => {
  const d = new Date(`${date}T12:00:00`);
  d.setDate(d.getDate() + n);
  return d.toLocaleDateString('sv-SE');
};
const dateLabel = (date) => new Date(`${date}T12:00:00`).toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', weekday: 'short' });
const photoUrls = new Map(); // shortcut: object URLs are never revoked; fine for a personal app's session
const photoUrl = (e) => {
  if (typeof e.photo === 'string') return e.photo; // new format; older photos are Blobs
  if (!photoUrls.has(e.id)) photoUrls.set(e.id, URL.createObjectURL(e.photo));
  return photoUrls.get(e.id);
};
const blobToDataUrl = (blob) => typeof blob === 'string' ? Promise.resolve(blob) : new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result);
  r.onerror = () => reject(r.error);
  r.readAsDataURL(blob);
});
const b64uToBytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

let toastTimer;
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), Math.max(3500, msg.length * 90)); // long errors stay readable
}

// file: a picked File/Blob or a stored data-URL string. 1024px for the AI; 480px once analysed (KEEP_PX).
const KEEP_PX = 480;
async function shrinkPhoto(file, max = 1024, quality = 0.8) {
  const url = typeof file === 'string' ? file : URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * scale);
    c.height = Math.round(img.naturalHeight * scale);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    // A data-URL string, not a Blob: iOS home-screen apps lose Blobs stored in IndexedDB
    // ("NotFoundError: The object can not be found here") while strings always read back.
    return c.toDataURL('image/jpeg', quality);
  } finally {
    if (url !== file) URL.revokeObjectURL(url);
  }
}
const keepSize = (photo) => shrinkPhoto(photo, KEEP_PX, 0.7).catch(() => null); // null: keep the original

// Photos analysed before shrinking existed: make them small once, in the background.
async function shrinkStoredPhotos() {
  for (const d of await allDays()) for (const s of SLOTS) for (const e of d.meals[s]) {
    if (!e.photo || e.small || e.status !== 'done') continue;
    const small = await keepSize(e.photo);
    if (small) await editDay(d.date, (day) => {
      const x = day.meals[s].find((y) => y.id === e.id);
      if (x) Object.assign(x, { photo: small, small: true });
    });
  }
}

// ---------- server ----------
// "오늘 오후 5:00" / "내일 오후 5:00": when the daily Gemini quota comes back, in the phone's own time.
const aiBackAt = (at = Number(localStorage.aiBlockedUntil) || nextQuotaReset()) =>
  `${new Date(at).toDateString() === new Date().toDateString() ? '오늘' : '내일'} ${new Date(at).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' })}`;
const aiBlocked = () => Number(localStorage.aiBlockedUntil) > Date.now();
// Cloudflare's free daily limits reset at midnight UTC (09:00 in Korea).
const serverBlocked = () => Number(localStorage.serverBlockedUntil) > Date.now();
const serverBackAt = () => new Date(Number(localStorage.serverBlockedUntil)).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
function blockServer() {
  const reset = new Date();
  reset.setUTCHours(24, 0, 0, 0);
  localStorage.serverBlockedUntil = reset.getTime();
  return Object.assign(new Error(`오늘 서버 무료 사용량이 다 찼어요. ${serverBackAt()}부터 다시 쓸 수 있어요. 그 전에는 칼로리를 직접 적어 저장할 수 있어요.`), { quota: 'server' });
}
async function api(path, body) {
  if (!localStorage.token && path !== '/api/claim') await claimToken();
  // iOS cuts a home-screen app's connections when it leaves the screen; Safari then says only "Load failed".
  const offline = () => Object.assign(new Error('연결이 끊겨 서버 답을 받지 못했어요. 앱을 화면에 켜 둔 채로 다시 시도해 주세요.'), { offline: true });
  let res;
  try {
    res = await fetch(path, {
      method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json', 'x-token': localStorage.token || '' },
      body: body && JSON.stringify(body),
    });
  } catch {
    throw offline();
  }
  const text = await res.text().catch(() => null);
  let data = null;
  try { data = JSON.parse(text); } catch {}
  // Over the free plan's 100,000 requests a day, Cloudflare answers with its own error page (error 1027) instead of the app.
  if (data === null && (res.status === 429 || /1027/.test(text || ''))) throw blockServer();
  if (data === null) throw offline(); // the server always answers JSON, so no body means the line dropped
  if (data.quota === 'server') throw blockServer();
  if (data.quota === 'day') {
    localStorage.aiBlockedUntil = nextQuotaReset();
    throw Object.assign(new Error(`오늘 AI 무료 사용량을 다 썼어요. ${aiBackAt()}부터 다시 쓸 수 있어요. 그 전에는 칼로리를 직접 적어 저장할 수 있어요.`), { quota: 'day' });
  }
  if (data.quota === 'minute') {
    throw Object.assign(new Error(`AI를 짧은 시간에 많이 써서 잠깐 막혔어요. ${data.retryAfter}초 뒤에 다시 쓸 수 있어요.`), { quota: 'minute', retryAfter: data.retryAfter });
  }
  if (data.busy) throw Object.assign(new Error('구글 AI가 지금 붐벼서 분석하지 못했어요. 잠시 뒤 AI로 다시 계산을 눌러 주세요.'), { busy: true });
  if (res.ok && path === '/api/ai') delete localStorage.aiBlockedUntil;
  if (res.status === 401) throw new Error('연결 코드가 맞지 않아요. 설정 → 연결 코드에서 다시 입력해 주세요.');
  if (!res.ok) throw new Error(data.error || `서버 오류 (${res.status})`);
  return data;
}
async function claimToken() {
  const res = await fetch('/api/claim', { method: 'POST' });
  if (!res.ok) throw new Error(`서버에 연결하지 못했어요 (${res.status})`);
  localStorage.token = (await res.json()).token;
}
const logSlot = (date, slot) => api('/api/log', { date, slot }).catch(() => {}); // best effort: worst case is one extra reminder

// ---------- state ----------
const RANGES = [['day', '일별'], ['week', '주간'], ['month', '월간']];
const defaultRange = () => localStorage.defaultRange || 'day';
const KEEP_OPTIONS = [['', '끄기'], ['3', '3개월'], ['6', '6개월'], ['12', '1년']];
const WEIGHT_RANGES = [['1', '1개월'], ['3', '3개월'], ['', '전체']];
const CLEAR_OPTIONS = [['1', '1개월'], ['3', '3개월'], ['6', '6개월'], ['12', '1년']];

// Clears meals, photos, advice and period marks from the days `pick(date)` selects; weight stays.
// Returns how many days it changed; dryRun only counts.
async function clearDays(pick, dryRun = false) {
  let changed = 0;
  for (const d of await allDays()) {
    if (!pick(d.date)) continue;
    const out = pruneDay(d, '9999-12-31');
    if (out && !SLOTS.some((s) => d.meals[s].length) && !d.advice && !d.period) continue; // nothing to remove
    changed++;
    if (!dryRun) await (out ? saveDay(out) : delKey(`day:${d.date}`));
  }
  return changed;
}
// Auto-delete (설정 → 오래된 기록 정리): everything older than `months`.
const pruneOldDays = (months, dryRun = false) =>
  months ? clearDays((date) => date < monthsAgo(today(), Number(months)), dryRun) : Promise.resolve(0);
const state = { tab: 'today', date: today(), profile: null, range: defaultRange(), anchor: today(), editing: null };

// Period start/end marks ({ date: 'start' | 'end' }) as stored on the day records.
const flagsOf = (days) => Object.fromEntries(days.filter((d) => d.period).map((d) => [d.date, d.period]));
const periodFlags = async () => flagsOf(await allDays());
const tracksPeriod = () => state.profile?.sex === 'f';

// Weigh-ins during a period are mostly water, so targets use the latest one outside a period.
async function currentWeight() {
  const all = await allDays();
  const flags = flagsOf(all);
  const days = all.filter((d) => d.weight).sort((a, b) => a.date.localeCompare(b.date));
  return (days.filter((d) => !periodDay(d.date, flags)).at(-1) ?? days.at(-1))?.weight ?? state.profile.weight;
}
async function target() {
  return dailyTarget({ ...state.profile, weight: await currentWeight() });
}

// ---------- AI ----------
// The three days before `date`, so the coach sees whether you rested or trained lately.
const recentExercise = async (date) =>
  (await Promise.all([3, 2, 1].map((n) => getDay(shiftDate(date, -n))))).map((d) => ({ date: d.date, exercise: d.exercise }));
const saveCoach = (d, res) => { d.advice = res.advice; d.exerciseAdvice = res.exercise || ''; d.adviceAt = Date.now(); };
// Advice newer than the last time the coach card was on screen open gets a "새 조언" mark.
const freshAdvice = (day) => (day.adviceAt || 0) > Number(localStorage.seenAdvice || 0);
const clock = (ms) => new Date(ms).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });

const BUSY_WAIT = 30; // seconds
const BUSY_RETRIES = 3;
const busyTries = new Map(); // entry id → automatic retries so far after "high demand"
async function analyze(date, slot, id) {
  const day = await getDay(date);
  const entry = day.meals[slot].find((e) => e.id === id);
  if (!entry) return;
  const others = { ...day, meals: { ...day.meals, [slot]: day.meals[slot].filter((e) => e.id !== id) } };
  try {
    const prompt = buildPrompt({
      profile: { ...state.profile, weight: await currentWeight() },
      day: others,
      target: await target(),
      time: date === today() ? nowHM() : `${entry.time} (지난 날짜 기록)`,
      newMeal: { slot, text: entry.text || (entry.photo ? '' : entry.foods.map((f) => f.name).join(', ')), hasPhoto: !!entry.photo }, // typed-in foods have no text
      recent: await recentExercise(date),
      period: periodDay(date, await periodFlags()),
    });
    let image;
    if (entry.photo) {
      try {
        image = (await blobToDataUrl(entry.photo)).split(',')[1];
      } catch {
        throw new Error('저장된 사진을 읽을 수 없어요. 이 기록을 삭제하고 사진을 다시 올려 주세요.');
      }
    }
    const res = await api('/api/ai', { prompt, image });
    busyTries.delete(id);
    const small = entry.photo && !entry.small ? await keepSize(entry.photo) : null; // the AI is done with the big one
    await updateEntry(date, slot, id, (e, d) => {
      if (small) Object.assign(e, { photo: small, small: true });
      const n = (v) => Math.max(0, Math.round(Number(v) || 0));
      e.foods = res.foods.map((f) => ({ name: String(f.name), kcal: n(f.kcal), protein: n(f.protein), carbs: n(f.carbs), fat: n(f.fat) }));
      e.status = 'done';
      delete e.error;
      saveCoach(d, res);
    });
    const done = (await getDay(date)).meals[slot].find((e) => e.id === id);
    if (done) toast(`${SLOT_NAMES[slot]} 분석 끝: ${done.foods.map((f) => f.name).join(', ') || '음식을 찾지 못했어요'} ${fmt1(entryKcal(done))} kcal. AI 조언도 새로 왔어요`);
  } catch (err) {
    // Connection dropped: keep it 'pending' so resumePending() picks it up when the app is back on screen.
    if (err.offline) return toast('연결이 끊겨 분석을 잠시 멈췄어요. 앱으로 돌아오면 이어서 분석해요.');
    if (err.quota === 'minute') { // short wait: stay 'pending' and pick it up again by itself
      setTimeout(resumePending, (err.retryAfter + 1) * 1000);
      return toast(`AI를 짧은 시간에 많이 써서 ${err.retryAfter}초 뒤에 이어서 분석해요.`);
    }
    // Google overloaded: usually over within a minute, so wait and retry a few times before giving up.
    const tries = (busyTries.get(id) || 0) + 1;
    if (err.busy && tries <= BUSY_RETRIES) {
      busyTries.set(id, tries);
      setTimeout(resumePending, BUSY_WAIT * 1000);
      return toast(`구글 AI가 지금 붐벼서 ${BUSY_WAIT}초 뒤에 다시 분석해요 (${tries}/${BUSY_RETRIES}).`);
    }
    busyTries.delete(id);
    await updateEntry(date, slot, id, (e) => { e.status = 'error'; e.error = err.message; });
    toast(err.message);
  }
}

async function askAdvice() {
  const date = state.date;
  const day = await getDay(date);
  try {
    toast('AI가 조언을 쓰고 있어요…');
    const res = await api('/api/ai', {
      prompt: buildPrompt({ profile: { ...state.profile, weight: await currentWeight() }, day, target: await target(), time: nowHM(), newMeal: null, recent: await recentExercise(date), period: periodDay(date, await periodFlags()) }),
    });
    await editDay(date, (d) => saveCoach(d, res));
    render();
    toast('AI 조언이 새로 왔어요');
  } catch (err) {
    toast(err.message);
  }
}

async function updateEntry(date, slot, id, fn) {
  await editDay(date, (day) => {
    const e = day.meals[slot].find((x) => x.id === id);
    if (e) fn(e, day);
  });
  if (state.date === date) render();
}

// One analysis at a time: each sees the foods the previous ones found, and a batch of
// photos stays under Gemini's free per-minute limit. analyze() never throws, so the chain holds.
let aiQueue = Promise.resolve();
const queued = new Set(); // entry ids waiting or in flight, so resuming never analyses one twice
function queueAnalysis(date, slot, id) {
  if (queued.has(id)) return;
  queued.add(id);
  aiQueue = aiQueue.then(() => analyze(date, slot, id)).finally(() => queued.delete(id));
}
// Entries left 'pending' because the app was closed or lost its connection mid-analysis.
async function resumePending() {
  for (const date of new Set([shiftDate(today(), -1), today(), state.date])) {
    const day = await getDay(date);
    for (const slot of SLOTS) for (const e of day.meals[slot]) if (e.status === 'pending') queueAnalysis(date, slot, e.id);
  }
}

async function addEntry(slot, fields) {
  const date = state.date;
  const entry = { id: crypto.randomUUID(), foods: [], status: 'pending', time: nowHM(), ...fields };
  await editDay(date, (day) => { // saved before the AI call, so a failed analysis never loses the photo
    day.meals[slot].push(entry);
    day.skipped = day.skipped.filter((s) => s !== slot);
  });
  render();
  logSlot(date, slot);
  if (entry.status === 'pending') queueAnalysis(date, slot, entry.id); // quick-add entries arrive already 'done'
}

// ---------- views ----------
// Collapsible coach card; open/closed is remembered per card (`key`) across days and restarts.
const coachCard = (key, title, food, exercise, actions, { fresh = false, at = 0 } = {}) => {
  const open = localStorage[`fold:${key}`] !== 'closed';
  const stamp = fresh ? '<span class="new">새 조언</span>' : at ? `<span class="stamp">${clock(at)}</span>` : '';
  return `<details class="card advice ${fresh ? 'fresh' : ''}" data-fold="${key}" ${open ? 'open' : ''}>
    <summary><span class="label">${icon('spark', 14)}${title}${stamp}</span>
      <span class="preview muted">${esc(food)}</span>${icon('down', 18)}</summary>
    <div class="coach-body">
      <div><span class="kind">식사</span><p>${esc(food)}</p></div>
      ${exercise ? `<div><span class="kind">운동</span><p>${esc(exercise)}</p></div>` : ''}
      ${actions}
    </div>
  </details>`;
};
async function periodRow(day) {
  if (!tracksPeriod()) return '';
  const n = periodDay(day.date, await periodFlags());
  const label = !n ? '생리 시작' : day.period === 'start' ? '시작 취소' : day.period === 'end' ? '끝 취소' : '오늘 끝났어요';
  return `<div class="period-row">
    ${n ? `<span class="period-chip">생리 ${n}일째</span><span class="muted">붓기와 늘어난 체중은 대부분 수분이에요</span>` : '<span class="muted">생리가 시작됐다면 눌러 주세요</span>'}
    <button class="btn" data-act="menstruation">${label}</button>
  </div>`;
}
async function viewToday() {
  const day = await getDay(state.date);
  // An open card shows the new advice this once; the next screen update drops the mark.
  // Decided once, up front: the awaits below give the mark-as-seen timer time to run before the card is drawn.
  const fresh = freshAdvice(day);
  if (fresh && localStorage['fold:coach'] !== 'closed') setTimeout(() => { localStorage.seenAdvice = Date.now(); });
  const goal = await target();
  const budget = goal + (day.exercise || 0);
  const eaten = Math.round(dayKcal(day)); // whole, so eaten and left add up on screen
  const left = budget - eaten;
  const isToday = state.date === today();
  const R = 102; // the plate's rim, between the dish edge (120) and the well (84)
  const C = 2 * Math.PI * R;
  const progress = Math.min(1, budget ? eaten / budget : 0);
  const macros = dayMacros(day);
  const pGoal = proteinTarget(await currentWeight());
  const water = day.water || 0;

  let fasting = '';
  if (isToday) {
    const last = lastMealAt([await getDay(shiftDate(state.date, -1)), day]);
    const mins = last ? Math.floor((Date.now() - new Date(last)) / 60000) : -1;
    if (mins >= 0) fasting = `마지막 식사 후 ${mins >= 60 ? `${Math.floor(mins / 60)}시간 ` : ''}${mins % 60}분째`;
  }

  const missing = [];
  if (isToday) {
    const now = nowHM();
    for (const [slot, at] of [['lunch', '13:30'], ['dinner', '19:30']]) {
      if (now >= at && !day.meals[slot].length && !day.skipped.includes(slot)) missing.push(SLOT_NAMES[slot]);
    }
  }

  const entryHtml = (slot, e) => {
    const names = e.status === 'pending' ? 'AI가 분석하고 있어요…' : e.foods.map((f) => f.name).join(', ') || e.text || '음식을 찾지 못했어요';
    const kcal = e.status === 'error' ? '분석 실패 · 눌러서 다시 시도하거나 삭제' : e.status === 'pending' ? '보통 10~20초 걸려요. 앱을 켜 둔 채로 기다려 주세요' : `${fmt1(entryKcal(e))} kcal`;
    return `<button class="entry ${e.status}" data-act="open" data-slot="${slot}" data-id="${e.id}">
      ${e.photo ? `<img src="${photoUrl(e)}" alt="">` : `<span class="thumb">${icon('pencil', 20)}</span>`}
      <span class="what"><span class="names">${esc(names)}</span><span class="kcal">${esc(kcal)}</span></span>
    </button>`;
  };

  const mealHtml = (slot) => {
    const entries = day.meals[slot];
    const skipped = day.skipped.includes(slot);
    const sum = entries.reduce((a, e) => a + entryKcal(e), 0);
    return `<li class="meal" data-slot="${slot}">
      <div class="meal-head"><h2>${SLOT_NAMES[slot]}</h2><span class="muted">${entries.length ? `${fmt1(sum)} kcal` : ''}</span></div>
      ${entries.map((e) => entryHtml(slot, e)).join('')}
      ${skipped
        ? `<div class="row skipped">안 먹었어요 <button class="btn ghost" data-act="unskip" data-slot="${slot}">취소</button></div>`
        : `<div class="row">
            <button class="btn" data-act="photo" data-slot="${slot}">${icon('camera', 16)}사진</button>
            <button class="btn" data-act="text" data-slot="${slot}">${icon('pencil', 16)}글로 적기</button>
            <button class="btn" data-act="quick" data-slot="${slot}">${icon('star', 16)}자주 먹는</button>
            ${!entries.length ? `<button class="btn ghost" data-act="skip" data-slot="${slot}">안 먹음</button>` : ''}
          </div>`}
    </li>`;
  };

  return `
    <header class="day-head">
      <button class="btn ghost icon" data-act="prev" aria-label="전날">${icon('left', 20)}</button>
      <h1><label class="date-pick">${isToday ? '오늘 · ' : ''}${dateLabel(state.date)}${icon('down', 16)}
        <input type="date" data-change="date" value="${state.date}" max="${today()}" aria-label="날짜를 골라 이동"></label></h1>
      <button class="btn ghost icon" data-act="next" aria-label="다음날" ${isToday ? 'disabled' : ''}>${icon('right', 20)}</button>
    </header>
    ${missing.length ? `<div class="banner">${missing.join(', ')} 기록이 아직 없어요. 사진이나 글로 남겨 주세요</div>` : ''}
    ${aiBlocked() ? `<div class="banner">오늘 AI 무료 사용량을 다 썼어요. <b>${aiBackAt()}</b>부터 다시 쓸 수 있어요. 그 전에는 기록을 눌러 칼로리를 직접 적을 수 있어요.</div>` : ''}
    <section class="plate ${left < 0 ? 'over' : ''}" aria-label="남은 칼로리 ${fmt(left)}">
      <svg viewBox="0 0 248 248" aria-hidden="true">
        <circle class="dish" cx="124" cy="124" r="120"/>
        <circle class="ring-bg" cx="124" cy="124" r="${R}" fill="none" stroke-width="10"/>
        <circle class="ring" cx="124" cy="124" r="${R}" fill="none" stroke-width="10" transform="rotate(-90 124 124)"
          stroke-dasharray="${C}" stroke-dashoffset="${C * (1 - progress)}"/>
        <circle class="well" cx="124" cy="124" r="84"/>
      </svg>
      <div class="center">
        <div class="left">${fmt(Math.abs(left))}</div>
        <div class="muted">${left < 0 ? 'kcal 초과' : 'kcal 남음'}</div>
      </div>
    </section>
    <div class="budget">
      <span>먹은 양<b>${fmt(eaten)}</b></span>
      <span>목표<b>${fmt(goal)}</b></span>
      <span>운동<b>+${fmt(day.exercise || 0)}</b></span>
    </div>
    <div class="card macros">
      <div class="protein">
        <span>단백질 <b>${macros.protein}</b> / ${pGoal}g</span>
        <span class="bar" role="progressbar" aria-label="단백질" aria-valuenow="${macros.protein}" aria-valuemax="${pGoal}"><i style="width:${Math.min(100, (macros.protein / pGoal) * 100)}%"></i></span>
      </div>
      <div class="meta muted">
        <span>탄수화물 ${macros.carbs}g · 지방 ${macros.fat}g</span>
        ${fasting ? `<span>${icon('clock', 14)}${fasting}</span>` : ''}
      </div>
    </div>
    ${await periodRow(day)}
    ${day.date !== today() && !day.advice ? '' : coachCard('coach', '오늘의 AI 코치', day.advice || '식사를 기록하면 다음 끼니를 추천해 드려요', day.exerciseAdvice,
      '<button class="btn ghost" data-act="advice">조언 다시 받기</button>', { fresh, at: day.adviceAt })}
    <ul class="meals">${SLOTS.map(mealHtml).join('')}</ul>
    <section class="card tile">
      <div class="tile-head"><h2>운동</h2><b>${fmt(day.exercise || 0)} kcal</b></div>
      <p class="muted">애플 건강 앱의 오늘 활동 칼로리를 가져와요</p>
      <div class="row four">
        <a class="btn" href="${SHORTCUT_RUN_URL}" aria-label="단축어 실행">실행</a>
        <button class="btn primary" data-act="paste-ex">붙여넣기</button>
        <button class="btn" data-act="edit-ex">직접 입력</button>
        <button class="btn" data-act="guide" data-guide="shortcut" aria-label="단축어 만드는 방법">만드는 법</button>
      </div>
    </section>
    <section class="card tile">
      <div class="tile-head"><h2>물 <span class="muted">한 잔 250ml</span></h2><b>${water} / ${WATER_GOAL}잔</b></div>
      <div class="row" style="justify-content:space-between">
        <div class="cups" aria-hidden="true">${Array.from({ length: Math.max(WATER_GOAL, water) }, (_, i) => `<i class="${i < water ? 'on' : ''}"></i>`).join('')}</div>
        <div class="row">
          <button class="btn icon" data-act="water" data-step="-1" aria-label="물 한 잔 빼기" ${water ? '' : 'disabled'}>${icon('minus', 16)}</button>
          <button class="btn primary" data-act="water" data-step="1">${icon('plus', 16)}한 잔</button>
        </div>
      </div>
    </section>`;
}

function dailyList(all) {
  const days = all
    .filter((d) => SLOTS.some((s) => d.meals[s].length) || d.skipped.length || d.weight || d.exercise)
    .sort((a, b) => b.date.localeCompare(a.date));
  if (!days.length) return '<p class="muted">아직 기록이 없어요. 오늘 첫 끼니를 남겨 보세요.</p>';
  return `<ul class="list">${days.map((d) => {
    const photos = SLOTS.flatMap((s) => d.meals[s]).filter((e) => e.photo).slice(0, 4);
    return `<li><button data-act="goto" data-date="${d.date}">
      <span><b>${dateLabel(d.date)}</b><br><span class="muted">${fmt(dayKcal(d))} kcal${d.exercise ? ` · 운동 ${fmt(d.exercise)}` : ''}${d.weight ? ` · ${d.weight}kg` : ''}</span></span>
      <span class="thumbs">${photos.map((e) => `<img src="${photoUrl(e)}" alt="">`).join('')}</span>
    </button></li>`;
  }).join('')}</ul>`;
}

const WEEKDAYS = ['월', '화', '수', '목', '금', '토', '일'];
const shortDate = (date) => `${+date.slice(5, 7)}월 ${+date.slice(8)}일`;
const datesFrom = (from, n) => Array.from({ length: n }, (_, i) => shiftDate(from, i));

function periodOf(range, anchor) {
  if (range === 'week') {
    const from = shiftDate(anchor, -((new Date(`${anchor}T12:00:00`).getDay() + 6) % 7)); // Monday
    return { list: datesFrom(from, 7), label: `${shortDate(from)} ~ ${shortDate(shiftDate(from, 6))}` };
  }
  const [y, m] = anchor.split('-').map(Number);
  return { list: datesFrom(`${anchor.slice(0, 8)}01`, new Date(y, m, 0).getDate()), label: `${y}년 ${m}월` };
}

function weekChart(list, byDate, goal) {
  const kcals = list.map((d) => (byDate[d] ? dayKcal(byDate[d]) : 0));
  const max = Math.max(goal * 1.4, ...kcals);
  const y = (v) => 150 - (v / max) * 130;
  const slot = 320 / 7;
  const statuses = list.map((d) => dayStatus(byDate[d], goal));
  const cx = (i) => i * slot + slot / 2;
  // Order matters: bars, then the goal line, then the numbers with a background halo so the line never crosses them.
  // The goal label sits in its own right-hand margin (x > 320) so it can't collide with a bar's number.
  return `<svg class="chart" viewBox="0 0 352 180" role="img" aria-label="주간 섭취 칼로리 그래프">
    ${list.map((d, i) => `<g data-act="goto" data-date="${d}" style="cursor:pointer">
        <rect x="${i * slot}" y="0" width="${slot}" height="180" fill="transparent"/>
        ${statuses[i] === 'none'
          ? `<rect x="${i * slot + 8}" y="146" width="${slot - 16}" height="4" rx="2" fill="var(--line)"/>`
          : `<rect x="${i * slot + 8}" y="${y(kcals[i])}" width="${slot - 16}" height="${150 - y(kcals[i])}" rx="4"
               fill="${statuses[i] === 'over' ? 'var(--neg)' : d === today() ? 'var(--accent)' : '#D8CFC2'}"/>`}
        <text x="${cx(i)}" y="170" text-anchor="middle" font-size="12" fill="${d === today() ? 'var(--ink)' : 'var(--muted)'}" font-weight="${d === today() ? 600 : 400}">${WEEKDAYS[i]}</text>
      </g>`).join('')}
    <line x1="0" x2="320" y1="${y(goal)}" y2="${y(goal)}" stroke="var(--ink-2)" stroke-width="1" stroke-dasharray="3 4" pointer-events="none"/>
    <g font-size="9" fill="var(--muted)" text-anchor="middle" paint-order="stroke" stroke="var(--bg)" stroke-width="4" stroke-linejoin="round" pointer-events="none">
      ${list.map((d, i) => statuses[i] === 'none' ? '' : `<text x="${cx(i)}" y="${y(kcals[i]) - 6}">${fmt(kcals[i])}</text>`).join('')}
    </g>
    <text x="324" y="${y(goal) - 2}" font-size="9" fill="var(--muted)" pointer-events="none">목표<tspan x="324" dy="11">${fmt(goal)}</tspan></text>
  </svg>`;
}

function monthGrid(list, byDate, goal) {
  const lead = (new Date(`${list[0]}T12:00:00`).getDay() + 6) % 7;
  const now = today();
  return `<div class="cal">
    ${WEEKDAYS.map((w) => `<span class="wd">${w}</span>`).join('')}
    ${'<span></span>'.repeat(lead)}
    ${list.map((d) => {
      const day = byDate[d];
      const status = dayStatus(day, goal);
      // A tiny plate per day: how full it got against the goal (the app's signature ring).
      const share = status === 'none' ? 0 : Math.min(1, dayKcal(day) / goal);
      const c = 2 * Math.PI * 9;
      return `<button class="cal-day ${status} ${d === now ? 'today' : ''}" data-act="goto" data-date="${d}" ${d > now ? 'disabled' : ''}
        aria-label="${shortDate(d)} ${status === 'none' ? '기록 없음' : `${fmt(dayKcal(day))}kcal`}">
        <span>${+d.slice(8)}</span>
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle class="mini-bg" cx="12" cy="12" r="9" fill="none" stroke-width="3"/>
          ${share ? `<circle class="mini" cx="12" cy="12" r="9" fill="none" stroke-width="3" transform="rotate(-90 12 12)" stroke-dasharray="${c}" stroke-dashoffset="${c * (1 - share)}"/>` : ''}</svg>
      </button>`;
    }).join('')}
  </div>`;
}

async function viewHistory() {
  const all = await allDays();
  const seg = `<div class="seg">${RANGES.map(([k, label]) =>
    `<button data-act="range" data-range="${k}" aria-pressed="${state.range === k}">${label}</button>`).join('')}</div>`;
  if (state.range === 'day') return `<h1>기록</h1>${seg}${dailyList(all)}`;

  const byDate = Object.fromEntries(all.map((d) => [d.date, d]));
  const goal = await target(); // shortcut: past days use today's target; fine while weight changes slowly
  const { list, label } = periodOf(state.range, state.anchor);
  const s = summarize(list.map((d) => byDate[d]).filter(Boolean), goal);
  const wc = s.weightChange === null ? '-' : `${s.weightChange > 0 ? '+' : ''}${s.weightChange}kg`;
  const report = state.range === 'week' ? await get(`report:${list[0]}`) : null;
  const reportHtml = state.range !== 'week' ? '' : coachCard('week', '주간 리포트',
    report ? report.text : '이번 주 기록을 돌아보고 다음 주에 실천할 팁을 알려 드려요', report?.exercise,
    `<button class="btn ghost" data-act="week-report" data-from="${list[0]}" ${s.logged ? '' : 'disabled'}>${report ? '리포트 다시 받기' : 'AI 주간 리포트 받기'}</button>`);
  return `<h1>기록</h1>${seg}
    <header class="day-head">
      <button class="btn ghost icon" data-act="period" data-step="-1" aria-label="이전">${icon('left', 20)}</button>
      <h2>${label}</h2>
      <button class="btn ghost icon" data-act="period" data-step="1" aria-label="다음" ${list.includes(today()) ? 'disabled' : ''}>${icon('right', 20)}</button>
    </header>
    <dl class="stats">
      <div><dt>하루 평균</dt><dd>${s.logged ? `${fmt(s.avg)} kcal` : '-'}</dd></div>
      <div><dt>목표 지킨 날</dt><dd>${s.kept} / ${s.logged}일</dd></div>
      <div><dt>운동 합계</dt><dd>${fmt(s.exercise)} kcal</dd></div>
      <div><dt>체중 변화</dt><dd>${wc}</dd></div>
    </dl>
    ${state.range === 'week' ? weekChart(list, byDate, goal) : monthGrid(list, byDate, goal)}
    ${reportHtml}
    <p class="muted">${state.range === 'week' ? '빨간 막대는 목표를 넘긴 날, 테마색 막대는 오늘이에요.' : '동그라미가 찰수록 목표에 가깝게 먹은 날이에요. 빨간색은 목표를 넘긴 날이에요.'} 운동한 만큼 그날 목표가 늘어나요. 날짜를 누르면 그날 기록으로 가요.</p>`;
}

async function viewWeight() {
  const all = await allDays();
  const flags = flagsOf(all);
  const points = all.filter((d) => d.weight).sort((a, b) => a.date.localeCompare(b.date));
  const swollen = (p) => periodDay(p.date, flags) > 0; // period weigh-ins: shown, but kept out of the trend
  const steady = points.filter((p) => !swollen(p));
  const now = points.at(-1)?.weight ?? state.profile.weight;
  const periodNote = points.length && swollen(points.at(-1))
    ? `생리 기간이라 붓기가 섞여 있을 수 있어요. ${steady.length ? `목표 칼로리와 예상일은 생리 전 체중(${steady.at(-1).weight}kg)으로 계산해요.` : ''}`
    : '';
  const goal = state.profile.goal;
  const todayDay = await getDay(today());
  const months = Number(localStorage.weightRange || 0); // 0 = 전체
  const shown = months ? points.filter((p) => p.date >= monthsAgo(today(), months)) : points;
  let chart = `<p class="muted">${points.length ? '이 기간에는 체중 기록이 없어요.' : '체중을 기록하면 그래프가 그려져요.'}</p>`;
  if (shown.length) {
    const ws = [...shown.map((p) => p.weight), goal];
    const lo = Math.min(...ws) - 1, hi = Math.max(...ws) + 1;
    const x = (i) => (shown.length === 1 ? 160 : 10 + (i / (shown.length - 1)) * 300); // one weigh-in: a dot in the middle
    const y = (w) => 10 + ((hi - w) / (hi - lo)) * 140;
    chart = `<svg class="chart" viewBox="0 0 320 170" role="img" aria-label="체중 변화 그래프">
      <line x1="10" x2="310" y1="${y(goal)}" y2="${y(goal)}" stroke="var(--ink-2)" stroke-dasharray="3 4"/>
      <text x="310" y="${y(goal) - 6}" text-anchor="end" font-size="11" fill="var(--muted)">목표 ${goal}kg</text>
      <polyline fill="none" stroke="var(--accent)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" points="${shown.map((p, i) => `${x(i)},${y(p.weight)}`).join(' ')}"/>
      ${shown.map((p, i) => `<circle cx="${x(i)}" cy="${y(p.weight)}" r="${i === shown.length - 1 ? 4.5 : 3}" fill="${swollen(p) ? 'var(--card)' : i === shown.length - 1 ? 'var(--accent)' : 'var(--card)'}" stroke="${swollen(p) ? 'var(--muted)' : 'var(--accent)'}" stroke-width="2" ${swollen(p) ? 'stroke-dasharray="2 2"' : ''}/>`).join('')}
      <text x="${x(0)}" y="166" font-size="11" fill="var(--muted)" text-anchor="${shown.length === 1 ? 'middle' : 'start'}">${shown[0].date.slice(5)}</text>
      ${shown.length > 1 ? `<text x="310" y="166" text-anchor="end" font-size="11" fill="var(--muted)">${shown.at(-1).date.slice(5)}</text>` : ''}
    </svg>${shown.some(swollen) ? '<p class="muted">회색 점선 동그라미는 생리 기간 체중이에요. 붓기가 섞여 있어서 예상일 계산에서는 빼요.</p>' : ''}`;
  }
  const togo = Math.round(((steady.at(-1)?.weight ?? now) - goal) * 10) / 10; // water weight must not look like lost progress
  const eta = goalEta(steady, goal);
  const etaText = eta.date
    ? `지금 추세(주 ${eta.perWeek}kg)라면 <b>${new Date(`${eta.date}T12:00:00`).toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric' })}</b>쯤 목표에 도달해요.`
    : {
        'more-data': '1주 이상에 걸쳐 3번 넘게 체중을 기록하면 목표 달성 예상일을 알려 드려요.',
        'not-losing': `최근 4주 추세가 주 ${eta.perWeek > 0 ? '+' : ''}${eta.perWeek}kg이라 아직 예상일을 계산할 수 없어요.`,
      }[eta.reason] || '';
  const bmiText = (kg) => { const b = bmi(state.profile, kg); return `<b>${b.value.toFixed(1)}</b>${b.label && ` ${b.label}`}`; };
  return `<h1>체중</h1>
    <p>지금 <b>${now}kg</b> · ${togo > 0 ? `목표까지 ${togo}kg 남았어요` : '목표에 도달했어요'}</p>
    <p>BMI ${bmiText(now)} · 목표 체중이면 ${bmiText(goal)}</p>
    ${periodNote ? `<p class="muted">${periodNote}</p>` : ''}
    ${etaText ? `<p class="muted">${etaText}</p>` : ''}
    <form class="stack" data-form="weight">
      <label>날짜<input name="date" type="date" required value="${today()}" max="${today()}"></label>
      <label>체중 (kg)<input name="weight" type="number" inputmode="decimal" step="0.1" min="20" max="300" required value="${todayDay.weight ?? ''}"></label>
      <button class="btn primary">기록하기</button>
    </form>
    <div class="seg">${WEIGHT_RANGES.map(([k, label]) =>
      `<button data-act="weight-range" data-months="${k}" aria-pressed="${(localStorage.weightRange || '') === k}">${label}</button>`).join('')}</div>
    ${chart}
    <ul class="list">${[...points].reverse().slice(0, 14).map((p) => `<li><button data-act="goto" data-date="${p.date}"><span>${dateLabel(p.date)}${swollen(p) ? ' <span class="muted">· 생리</span>' : ''}</span><b>${p.weight}kg</b></button></li>`).join('')}</ul>`;
}

const profileForm = (p = {}, submit) => `
  <form class="stack" data-form="profile">
    <label>성별<select name="sex" required>
      <option value="f" ${p.sex === 'f' ? 'selected' : ''}>여성</option>
      <option value="m" ${p.sex === 'm' ? 'selected' : ''}>남성</option>
    </select></label>
    <label>나이<input name="age" type="number" inputmode="numeric" min="10" max="100" required value="${p.age ?? ''}"></label>
    <label>키 (cm)<input name="height" type="number" inputmode="decimal" step="0.1" min="100" max="230" required value="${p.height ?? ''}"></label>
    <label>시작 몸무게 (kg)<input name="weight" type="number" inputmode="decimal" step="0.1" min="20" max="300" required value="${p.weight ?? ''}"></label>
    <label>목표 몸무게 (kg)<input name="goal" type="number" inputmode="decimal" step="0.1" min="20" max="300" required value="${p.goal ?? ''}"></label>
    <div class="row">
      <button class="btn primary">${submit}</button>
      ${p.sex ? '<button type="button" class="btn ghost" data-act="edit" data-what="">취소</button>' : ''}
    </div>
  </form>`;

function viewSetup() {
  return `<h1>시작하기</h1>
    <p class="muted">하루에 먹어도 되는 칼로리를 계산하려고 아래 정보가 필요해요. 정보는 이 휴대폰에만 저장돼요.</p>
    ${profileForm({}, '시작하기')}`;
}

async function viewSettings() {
  const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  const pushOk = 'PushManager' in window && 'Notification' in window;
  const perm = pushOk ? Notification.permission : 'unsupported';
  const status = await api('/api/check').catch((err) => ({ error: err.message }));
  const bytes = (await navigator.storage?.estimate?.().catch(() => null))?.usage;
  const usage = bytes ? (bytes < 1e6 ? `${Math.max(1, Math.round(bytes / 1e3))}KB` : `${(bytes / 1e6).toFixed(1)}MB`) : '';
  const p = state.profile;
  const keyForm = state.editing === 'key' || !status.hasKey;
  return `<h1>설정</h1>
    <section class="block"><h2>AI 키 (Gemini)</h2>
      ${!keyForm
        ? `<p class="row">${icon('check', 18)}등록돼 있어요</p><div><button class="btn" data-act="edit" data-what="key">키 바꾸기</button></div>`
        : `<p class="muted">${status.error ? esc(status.error) : '처음 한 번만 하면 돼요. 구글 계정만 있으면 무료예요. 키는 앱 서버에 내 연결 코드와 함께 저장되고, 다른 사람과 같이 쓰지 않아요.'}</p>
          <div class="row">
            <button class="btn" data-act="guide" data-guide="key">${icon('book', 16)}그림으로 보는 방법</button>
            <a class="btn" href="${AISTUDIO_KEY_URL}" target="_blank" rel="noopener">AI Studio 열기</a>
          </div>
          <form class="stack" data-form="gemini">
            <div class="row nowrap">
              <input name="key" type="password" autocomplete="off" placeholder="AIza로 시작하는 키" required aria-label="Gemini API 키">
              <button type="button" class="btn" data-act="paste-key">붙여넣기</button>
            </div>
            <div class="row">
              <button class="btn primary">키 저장</button>
              ${status.hasKey ? '<button type="button" class="btn ghost" data-act="edit" data-what="">취소</button>' : ''}
            </div>
          </form>`}
    </section>
    <section class="block"><h2>내 정보</h2>
      ${state.editing === 'profile'
        ? profileForm(p, '저장')
        : `<dl class="info">
            <div><dt>성별</dt><dd>${p.sex === 'm' ? '남성' : '여성'}</dd></div>
            <div><dt>나이</dt><dd>${p.age}세</dd></div>
            <div><dt>키</dt><dd>${p.height}cm</dd></div>
            <div><dt>시작 몸무게</dt><dd>${p.weight}kg</dd></div>
            <div><dt>목표 몸무게</dt><dd>${p.goal}kg</dd></div>
            <div><dt>하루 목표</dt><dd>${fmt(await target())} kcal</dd></div>
          </dl>
          <button class="btn" data-act="edit" data-what="profile">수정</button>`}
    </section>
    <section class="block"><h2>점심·저녁 알림</h2>
      <p class="muted">13:30, 19:30까지 기록이 없으면 알려 드려요.
      ${!standalone ? '<br>알림은 Safari의 공유 버튼 → "홈 화면에 추가"로 설치한 앱에서만 켤 수 있어요.' : ''}
      ${perm === 'granted' ? '<br>알림이 켜져 있어요.' : perm === 'denied' ? '<br>알림이 차단돼 있어요. 아이폰 설정 → 알림 → 다이어트에서 허용해 주세요.' : ''}</p>
      <div class="row">
        <button class="btn primary" data-act="push-on" ${pushOk ? '' : 'disabled'}>알림 켜기</button>
        <button class="btn" data-act="push-test" ${perm === 'granted' ? '' : 'disabled'}>테스트 알림 보내기</button>
      </div>
    </section>
    <section class="block"><h2>테마 색</h2>
      <div class="swatches">${THEMES.map((t) => `<button class="swatch" data-act="theme" data-theme="${t.id}" aria-pressed="${currentTheme().id === t.id}">
        <span style="background:${t.accent}">${currentTheme().id === t.id ? icon('check', 18) : ''}</span>${t.name}</button>`).join('')}</div>
    </section>
    <section class="block"><h2>기록 화면 기본 보기</h2>
      <p class="muted">기록 탭을 열 때 처음 보여 줄 화면이에요.</p>
      <div class="seg">${RANGES.map(([k, label]) =>
        `<button data-act="default-range" data-range="${k}" aria-pressed="${defaultRange() === k}">${label}</button>`).join('')}</div>
    </section>
    <section class="block"><h2>운동 칼로리 단축어</h2>
      <p class="muted">애플 건강 앱의 오늘 활동 칼로리를 가져오는 단축어예요. 아이폰 '단축어' 앱에서 한 번만 만들어 두세요.</p>
      <div class="row">
        <button class="btn" data-act="guide" data-guide="shortcut">${icon('book', 16)}그림으로 보는 방법</button>
        <a class="btn" href="${SHORTCUT_RUN_URL}">단축어 실행해 보기</a>
      </div>
    </section>
    <section class="block"><h2>연결 코드</h2>
      <p class="muted">앱을 다시 설치하거나 다른 기기에서 쓸 때 입력하는 코드예요. 다른 사람에게 알려 주지 마세요.</p>
      ${localStorage.token ? `<p><code>${esc(localStorage.token)}</code></p>` : '<p class="muted">아직 연결되지 않았어요. 첫 식사를 기록하면 자동으로 연결돼요.</p>'}
      <div class="row">
        ${localStorage.token ? '<button class="btn" data-act="copy-token">복사</button>' : ''}
        <button class="btn" data-act="enter-token">코드 입력</button>
      </div>
    </section>
    <section class="block"><h2>백업</h2>
      <p class="muted">기록과 사진은 이 휴대폰에만 있어요. 가끔 내보내서 파일 앱이나 아이클라우드에 저장해 두세요.</p>
      <div class="row">
        <button class="btn" data-act="export">내보내기</button>
        <button class="btn" data-act="import">가져오기</button>
      </div>
    </section>
    <section class="block"><h2>오래된 기록 정리</h2>
      <p class="muted">고른 기간보다 오래된 식사 기록, 사진, AI 조언, 생리 기록을 앱을 열 때마다 자동으로 지워요. 체중 기록은 그래프와 목표 계산에 쓰여서 남겨요. 지운 기록은 되돌릴 수 없어요.</p>
      <div class="seg">${KEEP_OPTIONS.map(([k, label]) =>
        `<button data-act="keep-months" data-months="${k}" aria-pressed="${(localStorage.keepMonths || '') === k}">${label}</button>`).join('')}</div>
      ${usage ? `<p class="muted">지금 이 앱이 휴대폰에서 쓰는 용량: 약 ${usage}</p>` : ''}
      <h3>지금 바로 지우기</h3>
      <p class="muted">고른 기간보다 오래된 식사 기록, 사진, AI 조언, 생리 기록을 한 번만 지워요. 체중 기록은 남아요.</p>
      <div class="row">${CLEAR_OPTIONS.map(([k, label]) =>
        `<button class="btn" data-act="clear-older" data-months="${k}">${label} 전</button>`).join('')}</div>
    </section>`;
}

async function render() {
  const tabs = document.getElementById('tabs');
  tabs.hidden = !state.profile;
  for (const b of tabs.querySelectorAll('button')) {
    if (b.dataset.tab === state.tab) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
  const view = !state.profile ? viewSetup : { today: viewToday, history: viewHistory, weight: viewWeight, settings: viewSettings }[state.tab];
  const banner = serverBlocked() ? `<div class="banner pinned">오늘 서버 무료 사용량이 다 찼어요. AI 분석과 식사 알림이 <b>${serverBackAt()}</b>까지 멈춰요. 그 전에는 칼로리를 직접 적어 저장할 수 있어요.</div>` : '';
  $app.innerHTML = banner + await view();
}

// ---------- dialogs ----------
function openTextDialog(slot) {
  $dialog.innerHTML = `<form method="dialog" class="stack" data-form="text" data-slot="${slot}">
    <h2>${SLOT_NAMES[slot]} 기록</h2>
    <label>무엇을 얼마나 드셨나요?<textarea name="text" required placeholder="예: 김치찌개 1인분, 공깃밥 반 공기, 계란말이 2조각"></textarea></label>
    <div class="row"><button class="btn primary">AI로 칼로리 계산</button><button type="button" class="btn" data-act="manual">직접 입력</button><button class="btn ghost" value="cancel" formnovalidate>닫기</button></div>
  </form>`;
  $dialog.showModal();
}

const NUTRIENTS = [['carbs', '탄수화물'], ['protein', '단백질'], ['fat', '지방']];
const foodRow = (f = {}, required = '') => `<div class="food-row">
    <input name="name" placeholder="음식" value="${esc(f.name ?? '')}" aria-label="음식 이름" pattern=".*\\S.*" ${required}>
    <input name="kcal" type="number" inputmode="decimal" min="0" step="0.1" placeholder="kcal" value="${esc(f.kcal ?? '')}" aria-label="칼로리" ${required}>
    <button type="button" class="btn ghost" data-act="row-del" aria-label="이 음식 빼기">✕</button>
    <div class="grams">${NUTRIENTS.map(([k, label]) =>
      `<label>${label} (g)<input name="${k}" type="number" inputmode="decimal" min="0" step="0.1" placeholder="0" value="${esc(f[k] ?? '')}"></label>`).join('')}</div>
  </div>`;
const readFoods = (form) => [...form.querySelectorAll('.food-row')].map((row) => {
  const num = (k) => Math.max(0, round1(+row.querySelector(`[name="${k}"]`).value || 0));
  return { name: row.querySelector('[name="name"]').value.trim(), kcal: num('kcal'), protein: num('protein'), carbs: num('carbs'), fat: num('fat') };
}).filter((f) => f.name || f.kcal);

// Replaces the text dialog, which is already open; what was typed there becomes the food's name.
function showManualForm(slot, name) {
  $dialog.innerHTML = `<form method="dialog" data-form="manual" data-slot="${slot}">
    <h2>${SLOT_NAMES[slot]} 직접 입력</h2>
    <p class="muted">AI를 쓰지 않고 적은 숫자 그대로 저장해요. 소수점 한 자리까지 쓸 수 있고, 모르는 영양소는 비워 두세요.</p>
    <div id="food-rows">${foodRow({ name }, 'required')}</div>
    <button type="button" class="btn ghost" data-act="row-add">+ 음식 추가</button>
    <div class="row" style="margin-top:12px"><button class="btn primary">저장</button><button class="btn ghost" value="cancel" formnovalidate>닫기</button></div>
  </form>`;
}

async function openEntryDialog(slot, id) {
  const day = await getDay(state.date);
  const e = day.meals[slot].find((x) => x.id === id);
  if (!e) return;
  $dialog.innerHTML = `<form method="dialog" data-form="entry" data-slot="${slot}" data-id="${id}">
    <h2>${SLOT_NAMES[slot]} · ${esc(e.time)}</h2>
    ${e.photo ? `<img src="${photoUrl(e)}" alt="식사 사진">` : ''}
    ${e.photo
      ? `<label>설명<textarea name="text" placeholder="예: 남편이랑 둘이 먹음, 나는 밥 반 공기">${esc(e.text || '')}</textarea></label>`
      : e.text ? `<p>${esc(e.text)}</p>` : ''}
    ${e.status === 'error' ? `<p class="banner">분석하지 못했어요: ${esc(e.error)}<br>아래에서 <b>AI로 다시 계산</b>하거나, 음식과 칼로리를 직접 적어 저장하거나, <b>삭제</b>할 수 있어요.</p>` : ''}
    <p class="muted">AI가 계산한 숫자는 추정치예요. 틀린 곳은 직접 고쳐 주세요.</p>
    <div id="food-rows">${(e.foods.length ? e.foods : [{}]).map((f) => foodRow(f)).join('')}</div>
    <button type="button" class="btn ghost" data-act="row-add">+ 음식 추가</button>
    <div class="row" style="margin-top:12px">
      <button class="btn primary" value="save">저장</button>
      <button type="button" class="btn" data-act="reanalyze">AI로 다시 계산</button>
      <button type="button" class="btn danger" data-act="delete-entry">삭제</button>
      <button class="btn ghost" value="cancel" formnovalidate>닫기</button>
    </div>
  </form>`;
  $dialog.showModal();
}

let quickList = [];
async function openQuickDialog(slot) {
  quickList = frequentFoods(await allDays());
  $dialog.innerHTML = `<h2>${SLOT_NAMES[slot]}: 자주 먹는 음식</h2>
    ${quickList.length
      ? `<p class="muted">누르면 바로 기록돼요. AI를 쓰지 않아서 무료 사용량도 아껴요.</p>
         <ul class="list">${quickList.map((f, i) => `<li><button data-act="quick-add" data-slot="${slot}" data-i="${i}">
           <span>${esc(f.name)}<br><span class="muted">${f.count}번 먹음${f.protein ? ` · 단백질 ${f.protein}g` : ''}</span></span>
           <b>${fmt1(f.kcal)} kcal</b></button></li>`).join('')}</ul>`
      : '<p class="muted">아직 기록한 음식이 없어요. 사진이나 글로 몇 번 기록하면 여기에 모여요.</p>'}
    <button class="btn" data-act="close-dialog">닫기</button>`;
  $dialog.showModal();
}

// ---------- events ----------
let photoSlot = null;
let photoFiles = [];
// Picking photos opens a note box first, e.g. "남편이랑 둘이 먹음, 나는 밥 반 공기", so a shared table isn't counted as all hers.
document.getElementById('photo-input').addEventListener('change', (ev) => {
  photoFiles = [...ev.target.files];
  ev.target.value = '';
  if (!photoFiles.length || !photoSlot) return;
  $dialog.innerHTML = `<form method="dialog" class="stack" data-form="photo" data-slot="${photoSlot}">
    <h2>${SLOT_NAMES[photoSlot]} 사진${photoFiles.length > 1 ? ` ${photoFiles.length}장` : ''}</h2>
    <div class="thumbs">${photoFiles.map((f) => `<img src="${URL.createObjectURL(f)}" alt="">`).join('')}</div>
    <label>설명 (안 적어도 돼요)<textarea name="text" placeholder="예: 남편이랑 둘이 먹음, 나는 밥 반 공기랑 찌개 조금"></textarea></label>
    <p class="muted">같이 먹은 상이면 내가 먹은 양을 적어 주세요. 적지 않으면 1인분으로 계산해요.</p>
    <div class="row"><button class="btn primary">AI로 분석</button><button class="btn ghost" value="cancel" formnovalidate>취소</button></div>
  </form>`;
  $dialog.showModal();
});
async function addPhotos(slot, text) {
  const files = photoFiles;
  photoFiles = [];
  if (files.length > 1) toast(`사진 ${files.length}장을 차례로 분석할게요`);
  let failed = 0;
  for (const file of files) {
    try {
      await addEntry(slot, { photo: await shrinkPhoto(file), ...(text && { text }) });
    } catch {
      failed++;
    }
  }
  if (failed) toast(`사진 ${failed}장을 읽지 못했어요. 다른 사진으로 다시 시도해 주세요.`);
}

document.getElementById('import-input').addEventListener('change', async (ev) => {
  const file = ev.target.files[0];
  ev.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!Array.isArray(data.days)) throw new Error();
    if (!confirm(`백업 파일의 ${data.days.length}일치 기록을 불러올까요? 같은 날짜의 기록은 백업 내용으로 바뀌어요.`)) return;
    for (const d of data.days.map(normalizeDay)) {
      await saveDay(d); // photos stay data-URL strings, the format the app stores now
    }
    if (data.profile) await put('profile', (state.profile = data.profile));
    toast('백업을 불러왔어요');
    render();
  } catch {
    toast('백업 파일을 읽지 못했어요. 이 앱에서 내보낸 파일인지 확인해 주세요.');
  }
});

document.getElementById('tabs').addEventListener('click', (ev) => {
  const tab = ev.target.closest('button')?.dataset.tab;
  if (!tab) return;
  state.tab = tab;
  state.editing = null;
  if (tab === 'today') state.date = today();
  if (tab === 'history') Object.assign(state, { range: defaultRange(), anchor: today() });
  render();
  scrollTo(0, 0);
});

async function onAct(act, el) {
  const slot = el.dataset.slot;
  switch (act) {
    case 'prev': state.date = shiftDate(state.date, -1); return render();
    case 'next': state.date = shiftDate(state.date, 1); return render();
    case 'goto': state.date = el.dataset.date; state.tab = 'today'; render(); return scrollTo(0, 0);
    case 'range': state.range = el.dataset.range; state.anchor = today(); return render();
    case 'period': {
      const step = +el.dataset.step;
      const [y, m] = state.anchor.split('-').map(Number);
      state.anchor = state.range === 'week' ? shiftDate(state.anchor, 7 * step) : new Date(y, m - 1 + step, 1).toLocaleDateString('sv-SE');
      return render();
    }
    case 'photo': photoSlot = slot; return document.getElementById('photo-input').click();
    case 'text': return openTextDialog(slot);
    case 'manual': return showManualForm(el.form.dataset.slot, el.form.elements.text.value.trim());
    case 'quick': return openQuickDialog(slot);
    case 'quick-add': {
      const { count, ...food } = quickList[+el.dataset.i];
      await addEntry(slot, { foods: [food], status: 'done' });
      return toast(`${food.name}을(를) ${SLOT_NAMES[slot]}에 기록했어요`);
    }
    case 'close-dialog': return $dialog.close();
    case 'edit': state.editing = el.dataset.what || null; return render();
    case 'theme':
      localStorage.theme = el.dataset.theme;
      applyTheme();
      return render();
    case 'weight-range':
      localStorage.weightRange = el.dataset.months;
      return render();
    case 'clear-older': { // one-off, unlike keep-months which repeats on every launch
      const months = el.dataset.months;
      const label = CLEAR_OPTIONS.find(([k]) => k === months)[1];
      const count = await pruneOldDays(months, true);
      if (!count) return toast(`${label}보다 오래된 기록이 없어요`);
      if (!confirm(`${label}보다 오래된 ${count}일치 식사 기록, 사진, AI 조언, 생리 기록을 지울까요? 되돌릴 수 없어요. 필요하면 먼저 백업을 내보내 주세요.`)) return;
      await pruneOldDays(months);
      toast(`${count}일치 기록을 지웠어요`);
      return render();
    }
    case 'keep-months': {
      const months = el.dataset.months;
      const label = KEEP_OPTIONS.find(([k]) => k === months)[1];
      const count = await pruneOldDays(months, true);
      if (count && !confirm(`${label}보다 오래된 ${count}일치 식사 기록, 사진, AI 조언, 생리 기록이 지금 바로 지워져요. 되돌릴 수 없어요. 필요하면 먼저 백업을 내보내 주세요. 계속할까요?`)) return;
      localStorage.keepMonths = months;
      await pruneOldDays(months);
      toast(months ? `${label}보다 오래된 기록을 자동으로 정리할게요${count ? ` (${count}일치 정리함)` : ''}` : '자동 정리를 껐어요');
      return render();
    }
    case 'default-range':
      localStorage.defaultRange = el.dataset.range;
      toast(`기록 화면을 ${RANGES.find(([k]) => k === el.dataset.range)[1]}로 먼저 보여 드릴게요`);
      return render();
    case 'guide':
      $dialog.innerHTML = guideHtml(el.dataset.guide);
      $dialog.showModal();
      return $dialog.scrollTo(0, 0);
    case 'paste-key': {
      try {
        el.closest('form').querySelector('[name="key"]').value = (await navigator.clipboard.readText()).trim();
      } catch {
        toast('붙여넣지 못했어요. 입력칸을 길게 눌러 붙여넣어 주세요.');
      }
      return;
    }
    case 'water':
      await editDay(state.date, (day) => { day.water = Math.max(0, (day.water || 0) + +el.dataset.step); });
      return render();
    case 'week-report': {
      const from = el.dataset.from;
      const list = datesFrom(from, 7);
      const days = await Promise.all(list.filter((d) => d <= today()).map(getDay));
      const flags = await periodFlags();
      const periodDays = Object.fromEntries(days.map((d) => [d.date, periodDay(d.date, flags)]).filter(([, n]) => n));
      toast('AI가 한 주를 돌아보고 있어요…');
      try {
        const res = await api('/api/ai', {
          prompt: buildWeekPrompt({ profile: { ...state.profile, weight: await currentWeight() }, target: await target(), days, periodDays, label: `${shortDate(from)} ~ ${shortDate(list[6])}` }),
        });
        await put(`report:${from}`, { text: res.advice, exercise: res.exercise || '', at: Date.now() });
        toast('주간 리포트가 도착했어요');
        return render();
      } catch (err) {
        return toast(err.message);
      }
    }
    case 'open': return openEntryDialog(slot, el.dataset.id); // failed entries too: retry, fix by hand or delete
    case 'skip':
    case 'unskip': {
      await editDay(state.date, (day) => {
        day.skipped = act === 'skip' ? [...day.skipped, slot] : day.skipped.filter((s) => s !== slot);
      });
      if (act === 'skip') logSlot(state.date, slot);
      return render();
    }
    case 'advice': return askAdvice();
    case 'menstruation': { // one button: start → end on a later day; tapping a marked day again undoes that mark
      const n = periodDay(state.date, await periodFlags());
      const mark = await editDay(state.date, (d) => {
        if (d.period) return void delete d.period;
        return (d.period = n ? 'end' : 'start');
      });
      toast(mark === 'start' ? '생리 시작으로 표시했어요. 다음 AI 조언부터 반영돼요' : mark === 'end' ? '생리가 끝난 날로 표시했어요' : '표시를 지웠어요');
      return render();
    }
    case 'paste-ex': {
      try {
        const n = parseFloat((await navigator.clipboard.readText()).replace(/,/g, '').match(/\d+(\.\d+)?/)?.[0]);
        if (!(n >= 0)) throw new Error();
        return setExercise(n);
      } catch {
        return toast('클립보드에서 숫자를 찾지 못했어요. "단축어 실행"을 먼저 눌러 주세요. 단축어가 없다면 "만드는 방법"을 보세요.');
      }
    }
    case 'edit-ex': {
      const v = prompt('오늘 활동 칼로리 (kcal)', (await getDay(state.date)).exercise || '');
      if (v !== null && Number(v) >= 0) return setExercise(Number(v));
      return;
    }
    case 'row-add': return document.getElementById('food-rows').insertAdjacentHTML('beforeend', foodRow({}, el.form.dataset.form === 'manual' ? 'required' : ''));
    case 'row-del': return el.closest('.food-row').remove();
    case 'reanalyze':
    case 'delete-entry': {
      const form = el.closest('form');
      const { slot: s, id } = form.dataset;
      const note = form.querySelector('textarea[name="text"]')?.value.trim();
      $dialog.close();
      if (act === 'reanalyze') {
        await updateEntry(state.date, s, id, (x) => { x.status = 'pending'; if (note !== undefined) x.text = note; });
        return queueAnalysis(state.date, s, id);
      }
      if (!confirm('이 기록을 삭제할까요?')) return;
      await editDay(state.date, (day) => { day.meals[s] = day.meals[s].filter((x) => x.id !== id); });
      return render();
    }
    case 'push-on': {
      try {
        const perm = await Notification.requestPermission();
        if (perm !== 'granted') throw new Error('알림 권한이 꺼져 있어요. 아이폰 설정 → 알림에서 허용해 주세요.');
        const reg = await navigator.serviceWorker.ready;
        const { key } = await api('/api/vapid');
        await (await reg.pushManager.getSubscription())?.unsubscribe();
        const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uToBytes(key) });
        await api('/api/subscribe', { subscription: sub.toJSON() });
        toast('알림을 켰어요');
      } catch (err) {
        toast(err.message || '알림을 켜지 못했어요');
      }
      return render();
    }
    case 'push-test': {
      try {
        const { result } = await api('/api/test-push', {});
        toast(result === 'no-subscription' ? '먼저 알림을 켜 주세요' : `테스트 알림을 보냈어요 (${result})`);
      } catch (err) {
        toast(err.message);
      }
      return;
    }
    case 'copy-token':
      await navigator.clipboard.writeText(localStorage.token);
      return toast('연결 코드를 복사했어요');
    case 'enter-token': {
      const v = prompt('연결 코드를 붙여넣어 주세요');
      if (!v?.trim()) return;
      localStorage.token = v.trim();
      try {
        await api('/api/check');
        toast('연결했어요');
      } catch (err) {
        toast(err.message);
      }
      return render();
    }
    case 'export': return exportBackup();
    case 'import': return document.getElementById('import-input').click();
  }
}

async function setExercise(kcal) {
  await editDay(state.date, (day) => { day.exercise = Math.round(kcal); });
  toast(`운동 ${fmt(kcal)} kcal를 기록했어요`);
  render();
}

async function exportBackup() {
  const days = await allDays();
  for (const d of days) for (const s of SLOTS) for (const e of d.meals[s]) if (e.photo) e.photo = await blobToDataUrl(e.photo).catch(() => undefined); // an unreadable old photo must not block the backup
  const file = new File([JSON.stringify({ version: 1, profile: state.profile, days })], `diet-backup-${today()}.json`, { type: 'application/json' });
  if (navigator.canShare?.({ files: [file] })) {
    await navigator.share({ files: [file] }).catch(() => {});
  } else {
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(file), download: file.name });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
}

document.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-act]');
  if (el && !el.disabled) onAct(el.dataset.act, el);
});

// 'toggle' does not bubble, so listen in the capture phase to remember folded coach cards.
document.addEventListener('toggle', (ev) => {
  const key = ev.target.dataset?.fold;
  if (key) localStorage[`fold:${key}`] = ev.target.open ? 'open' : 'closed';
  if (key === 'coach' && ev.target.open) localStorage.seenAdvice = Date.now(); // opening it means it was read
}, true);

document.addEventListener('change', (ev) => {
  const v = ev.target.value;
  if (ev.target.dataset.change === 'date' && v && v <= today()) {
    state.date = v;
    render();
  }
});

document.addEventListener('submit', async (ev) => {
  const form = ev.target;
  const kind = form.dataset.form;
  if (!kind) return;
  if (ev.submitter?.value === 'cancel') return; // native dialog close
  ev.preventDefault();
  const data = Object.fromEntries(new FormData(form));
  if (kind === 'profile') {
    const first = !state.profile;
    state.editing = null;
    state.profile = { sex: data.sex, age: +data.age, height: +data.height, weight: +data.weight, goal: +data.goal };
    await put('profile', state.profile);
    navigator.storage?.persist?.();
    if (first) state.tab = 'settings'; // the AI key is the last setup step
    toast(first ? '마지막으로 AI 키를 등록해 주세요' : '저장했어요');
    return render();
  }
  if (kind === 'gemini') {
    toast('키를 확인하고 있어요…');
    try {
      await api('/api/gemini-key', { key: data.key });
      state.editing = null;
      toast('AI 키를 등록했어요');
    } catch (err) {
      toast(err.message);
    }
    return render();
  }
  if (kind === 'weight') {
    const date = data.date && data.date <= today() ? data.date : today();
    await editDay(date, (day) => { day.weight = Math.round(+data.weight * 10) / 10; });
    toast(`${dateLabel(date)} 체중을 기록했어요`);
    return render();
  }
  if (kind === 'text') {
    $dialog.close();
    return addEntry(form.dataset.slot, { text: data.text.trim() });
  }
  if (kind === 'manual') {
    const foods = readFoods(form);
    $dialog.close();
    if (!foods.length) return; // every row was removed
    await addEntry(form.dataset.slot, { foods, status: 'done' });
    return toast(`${SLOT_NAMES[form.dataset.slot]}에 기록했어요`);
  }
  if (kind === 'photo') {
    $dialog.close();
    return addPhotos(form.dataset.slot, data.text.trim());
  }
  if (kind === 'entry') {
    const foods = readFoods(form);
    $dialog.close();
    await updateEntry(state.date, form.dataset.slot, form.dataset.id, (e) => {
      e.foods = foods;
      if (data.text !== undefined) e.text = data.text.trim();
      e.status = 'done';
      delete e.error;
    });
    return render();
  }
});

// ---------- start ----------
applyTheme();
for (const b of document.querySelectorAll('#tabs button')) b.insertAdjacentHTML('afterbegin', icon(b.dataset.tab, 22));
navigator.serviceWorker?.register('/sw.js');
state.profile = (await get('profile')) || null;
// Coach advice is for the day it was written: once a day, drop it from earlier days.
async function dropOldAdvice() {
  if (localStorage.adviceSweep === today()) return;
  for (const d of await allDays()) {
    if (d.date < today() && (d.advice || d.exerciseAdvice)) {
      await editDay(d.date, (x) => { x.advice = ''; delete x.exerciseAdvice; delete x.adviceAt; });
    }
  }
  localStorage.adviceSweep = today();
}
// Back on screen: refresh the "missing meal" banner and finish analyses the phone cut off.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !state.profile) return;
  dropOldAdvice().catch(() => {}); // the app may have stayed open past midnight
  if (state.tab === 'today') render();
  resumePending();
});
render();
if (state.profile) {
  resumePending();
  // Housekeeping after the first screen is up; the deleted days are months old, so nothing on screen races them.
  pruneOldDays(localStorage.keepMonths).then((n) => n && render()).catch(() => {});
  shrinkStoredPhotos().catch(() => {});
  dropOldAdvice().catch(() => {});
}
