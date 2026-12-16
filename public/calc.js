// Pure logic shared by the app and the tests.
export const SLOTS = ['breakfast', 'lunch', 'dinner', 'snack', 'latenight', 'drink'];
export const SLOT_NAMES = { breakfast: '아침', lunch: '점심', dinner: '저녁', snack: '간식', latenight: '야식', drink: '술·음료' };
const MAIN_MEALS = ['breakfast', 'lunch', 'dinner'];
export const WATER_GOAL = 8; // cups of 250 ml
const MACROS = ['protein', 'carbs', 'fat'];

export const newDay = (date) => ({
  date,
  meals: Object.fromEntries(SLOTS.map((s) => [s, []])),
  skipped: [],
  exercise: 0,
  water: 0,
  weight: null,
  advice: '',
});

// Records saved before a slot existed lack its array; fill them in on read.
export function normalizeDay(day) {
  for (const s of SLOTS) day.meals[s] ||= [];
  day.skipped ||= [];
  return day;
}

// Mifflin-St Jeor BMR × 1.2 (sedentary; exercise is added separately) − 500 kcal deficit.
export function dailyTarget({ sex, age, height, weight }) {
  const bmr = 10 * weight + 6.25 * height - 5 * age + (sex === 'm' ? 5 : -161);
  return Math.max(sex === 'm' ? 1500 : 1200, Math.round((bmr * 1.2 - 500) / 10) * 10);
}

// 1.2 g per kg body weight: a common floor for keeping muscle while losing fat.
export const proteinTarget = (weight) => Math.round(weight * 1.2);

export const round1 = (n) => Math.round(n * 10) / 10; // amounts are kept to one decimal; also clears float noise from sums

// Korean adult cut-offs (23 and 25, lower than the WHO's 25 and 30). Under 19 they don't apply, so no label.
export function bmi({ height, age }, weight) {
  const value = round1(weight / (height / 100) ** 2);
  const label = age < 19 ? '' : value < 18.5 ? '저체중' : value < 23 ? '정상' : value < 25 ? '과체중' : '비만';
  return { value, label };
}

export const entryKcal = (entry) => round1(entry.foods.reduce((sum, f) => sum + (Number(f.kcal) || 0), 0));
export const dayKcal = (day) => round1(SLOTS.reduce((sum, s) => sum + day.meals[s].reduce((a, e) => a + entryKcal(e), 0), 0));

export function dayMacros(day) {
  const total = { protein: 0, carbs: 0, fat: 0 };
  for (const s of SLOTS) for (const e of day.meals[s]) for (const f of e.foods) for (const k of MACROS) total[k] = round1(total[k] + (Number(f[k]) || 0));
  return total;
}

// 'none' = nothing eaten logged, 'ok' = within target + exercise, 'over' = above it.
export function dayStatus(day, target) {
  if (!day || !SLOTS.some((s) => day.meals[s].length)) return 'none';
  return dayKcal(day) <= target + (day.exercise || 0) ? 'ok' : 'over';
}

// days: existing day records of one period, sorted by date.
export function summarize(days, target) {
  const logged = days.filter((d) => dayStatus(d, target) !== 'none');
  const weights = days.filter((d) => d.weight).map((d) => d.weight);
  return {
    logged: logged.length,
    kept: logged.filter((d) => dayStatus(d, target) === 'ok').length,
    avg: logged.length ? Math.round(logged.reduce((a, d) => a + dayKcal(d), 0) / logged.length) : 0,
    exercise: days.reduce((a, d) => a + (d.exercise || 0), 0),
    weightChange: weights.length >= 2 ? Math.round((weights.at(-1) - weights[0]) * 10) / 10 : null,
  };
}

// Most-logged foods first; the latest kcal/macros for a name win.
export function frequentFoods(days, limit = 15) {
  const byName = new Map();
  for (const d of [...days].sort((a, b) => a.date.localeCompare(b.date))) {
    for (const s of SLOTS) for (const e of d.meals[s]) for (const f of e.foods) {
      if (!f.name) continue;
      byName.set(f.name, { ...f, count: (byName.get(f.name)?.count || 0) + 1 });
    }
  }
  return [...byName.values()].sort((a, b) => b.count - a.count).slice(0, limit);
}

// Latest logged eating time ('YYYY-MM-DDTHH:MM') across the given days, or null.
export function lastMealAt(days) {
  let last = null;
  for (const d of days) for (const s of SLOTS) for (const e of d.meals[s]) {
    const at = `${d.date}T${e.time}`;
    if (!last || at > last) last = at;
  }
  return last;
}

// Linear trend over the last 28 days of weigh-ins. points: [{date, weight}] sorted by date.
export function goalEta(points, goal) {
  const last = points.at(-1);
  if (!last) return { reason: 'none' };
  if (last.weight <= goal) return { reason: 'reached' };
  const day = (p) => Date.parse(p.date) / 86400e3;
  const recent = points.filter((p) => day(last) - day(p) <= 28);
  if (recent.length < 3 || day(last) - day(recent[0]) < 7) return { reason: 'more-data' };
  const mx = recent.reduce((a, p) => a + day(p), 0) / recent.length;
  const my = recent.reduce((a, p) => a + p.weight, 0) / recent.length;
  const slope = recent.reduce((a, p) => a + (day(p) - mx) * (p.weight - my), 0) / recent.reduce((a, p) => a + (day(p) - mx) ** 2, 0);
  const perWeek = Math.round(slope * 70) / 10;
  if (slope >= 0) return { reason: 'not-losing', perWeek };
  const daysLeft = Math.ceil(Math.round(((last.weight - goal) / -slope) * 100) / 100); // round first: float noise must not add a day
  const date = new Date(Date.parse(last.date) + daysLeft * 86400e3).toISOString().slice(0, 10);
  return { date, perWeek };
}

// flags: { 'YYYY-MM-DD': 'start' | 'end' } from day records. Returns the 1-based day of the period
// `date` falls in (the end day included), or 0. shortcut: a period never marked as ended stops after
// 10 days on its own; if people want longer ones, make the cap a setting.
const PERIOD_MAX = 10;
export function periodDay(date, flags) {
  for (let n = 1; n <= PERIOD_MAX; n++) {
    const d = new Date(Date.parse(`${date}T12:00:00Z`) - (n - 1) * 86400e3).toISOString().slice(0, 10);
    if (flags[d] === 'start') return n;
    if (flags[d] === 'end' && n > 1) return 0; // an end before `date` closed it
  }
  return 0;
}

const PERIOD_RULE = (n) =>
  `생리 ${n}일째야. 이 시기에 늘어난 체중과 붓기는 대부분 수분이니 살이 찐 게 아니라고 안심시켜. 운동은 걷기·스트레칭·요가처럼 가볍게 권하고 쉬어도 괜찮다고 해. 식욕이 늘 수 있으니 탓하지 말고 단백질·철분이 든 음식(살코기, 달걀, 두부, 시금치 등)을 권해.`;

const describeDay = (day) =>
  SLOTS.map((s) => {
    if (day.skipped.includes(s)) return `${SLOT_NAMES[s]}: 안 먹음`;
    const foods = day.meals[s].flatMap((e) => e.foods.map((f) => `${f.name} ${f.kcal}kcal`));
    if (!foods.length && !MAIN_MEALS.includes(s)) return ''; // empty optional slots (간식·야식·술) are just noise
    return `${SLOT_NAMES[s]}: ${foods.length ? foods.join(', ') : '기록 없음'}`;
  }).filter(Boolean).join('\n');

const userLine = (p) => `사용자: ${p.sex === 'm' ? '남성' : '여성'}, ${p.age}세, ${p.height}cm, 현재 ${p.weight}kg, 목표 ${p.goal}kg.`;
// The target already holds the deficit, so the coach must not push the user to eat up to it.
// Only a finished day far below it (1000 / 1200 kcal) gets a warning.
const LIMIT_RULE = (p) => [
  '사용자는 목표 체중까지 살을 빼는 중이야. 하루 최대 섭취량은 감량하려고 이미 줄여 둔 상한선이지 채워야 하는 양이 아니야.',
  '상한선보다 적게 먹어도 괜찮아. 칼로리가 부족하다거나 더 먹어서 채우라고 하지 마. 운동으로 쓴 칼로리도 다시 먹어서 채울 필요 없어.',
  `예외: 저녁까지 먹었거나 안 먹음으로 표시한 날의 하루 총섭취량이 ${p.sex === 'm' ? 1200 : 1000}kcal보다 적을 때만, 너무 적게 먹으면 근육이 빠지고 폭식하기 쉽다고 부드럽게 한 문장으로 알려 줘. 아직 남은 끼니나 기록 안 한 끼니가 있으면 이 말은 하지 마.`,
].join('\n');
const FOODS_RULE = 'foods: 새 식사의 음식별 칼로리(kcal)와 단백질(protein), 탄수화물(carbs), 지방(fat) 그램을 한국 1인분 기준으로 추정해. 사진에 음식이 없으면 빈 배열.\n사진에 여러 사람이 함께 먹는 상이 차려져 있으면 전부 더하지 말고, 사용자 설명이 있으면 그 말대로, 없으면 1인분으로 사용자가 먹은 양만 계산해.';

const EXERCISE_RULE = [
  'exercise: 운동 조언을 1~2문장으로 따로 써. 운동 칼로리는 애플 건강 앱의 활동 에너지야.',
  '오늘 운동이 0kcal이면 아직 기록 전일 수 있으니 단정하지 말고, 지금 시간대에 할 수 있는 운동(예: 식후 20분 걷기)과 대략의 소모 칼로리를 제안해.',
  '최근 며칠 많이 했으면 쉬거나 가벼운 스트레칭을 권하고, 많이 먹은 날이라도 무리한 운동으로 만회하라고 하지는 마.',
].join('\n');

// newMeal: { slot, text?, hasPhoto } or null when the user only asks for advice.
// recent: the days before this one, [{ date, exercise }], so the coach can see the exercise pattern.
// period: day of the menstrual period (0 = not in one).
export function buildPrompt({ profile, day, target, time, newMeal, recent = [], period = 0 }) {
  const m = dayMacros(day);
  const lines = [
    '너는 친근한 한국인 다이어트 코치야.',
    userLine(profile),
    ...(period ? [PERIOD_RULE(period)] : []),
    `하루 최대 섭취량 ${target}kcal, 오늘 운동으로 ${day.exercise || 0}kcal 소모.`,
    LIMIT_RULE(profile),
    ...(recent.length ? [`최근 운동: ${recent.map((d) => `${d.date.slice(5)} ${d.exercise || 0}kcal`).join(', ')}`] : []),
    `단백질 권장량 ${proteinTarget(profile.weight)}g. 지금까지 단백질 ${m.protein}g, 탄수화물 ${m.carbs}g, 지방 ${m.fat}g.`,
    `지금 시각 ${time}. 오늘 지금까지 기록:`,
    describeDay(day),
  ];
  if (newMeal) {
    const what = newMeal.hasPhoto ? `첨부한 사진${newMeal.text ? `. 사용자 설명: "${newMeal.text}"` : ''}` : `"${newMeal.text}"`;
    lines.push(`새로 기록하는 ${SLOT_NAMES[newMeal.slot]}: ${what}`, FOODS_RULE);
  } else {
    lines.push('foods: 빈 배열로 둬.');
  }
  lines.push(
    'advice: 새 식사까지 포함해 오늘 먹은 양을 보고, 살이 빠지도록 다음 끼니를 무엇을 얼마나 가볍게 먹으면 좋을지 2~3문장으로 구체적으로 조언해. 남은 끼니가 없으면 더 먹으라고 하지 말고 오늘을 잘 마무리하게 해.',
    '단백질이 적으면 먹는 양을 늘리지 말고, 다음 끼니에서 밥·면·기름진 음식을 줄이고 살코기, 생선, 달걀, 두부로 바꾸게 해.',
    '굶은 끼니를 다음 끼니에 몰아 먹지 않도록 해.',
    '야식이나 술이 있으면 내일 아침을 어떻게 조절하면 좋을지도 한 문장 덧붙여. 운동 이야기는 advice가 아니라 exercise에 써.',
    EXERCISE_RULE,
  );
  return lines.join('\n');
}

// days: one record per date of the week (empty days included as newDay).
// periodDays: { 'YYYY-MM-DD': day of period } for the week's period days.
export function buildWeekPrompt({ profile, target, days, label, periodDays = {} }) {
  return [
    '너는 친근한 한국인 다이어트 코치야.',
    userLine(profile),
    ...(Object.keys(periodDays).length ? ['생리 기간이 있는 주야. 그 기간의 체중 증가와 운동 감소는 수분·컨디션 때문일 수 있으니 실패로 보지 말고 감안해.'] : []),
    LIMIT_RULE(profile),
    `하루 최대 섭취량 ${target}kcal (운동한 날은 운동 칼로리만큼 더 먹어도 넘긴 게 아니야), 단백질 권장량 ${proteinTarget(profile.weight)}g, 물 목표 ${WATER_GOAL}잔.`,
    `${label} 한 주 기록:`,
    ...days.map((d) => {
      const m = dayMacros(d);
      return `[${d.date}] 총 ${dayKcal(d)}kcal, 단백질 ${m.protein}g, 운동 ${d.exercise || 0}kcal, 물 ${d.water || 0}잔${d.weight ? `, 체중 ${d.weight}kg` : ''}${periodDays[d.date] ? `, 생리 ${periodDays[d.date]}일째` : ''}\n${describeDay(d)}`;
    }),
    'foods: 빈 배열로 둬.',
    'advice: 이번 주 식단을 돌아보고 잘한 점 1가지, 아쉬운 점 1~2가지(요일, 시간대, 간식 같은 패턴 중심), 다음 주에 실천할 구체적인 팁 2가지를 짧은 문단으로 써. 기록이 없는 날은 기록을 빠뜨린 것일 수 있다고 감안해.',
    'exercise: 이번 주 운동 칼로리 패턴(몇 번, 어느 요일, 얼마나)을 한 문장으로 짚고, 다음 주 운동 계획을 무리하지 않는 선에서 1~2문장으로 제안해. 운동 칼로리는 애플 건강 앱의 활동 에너지야.',
  ].join('\n');
}

// Gemini's free daily quota resets at midnight US Pacific time (17:00 KST in winter, 16:00 in summer).
// shortcut: off by an hour on the two daylight-saving switch days; fine for a "try again at" hint
export function nextQuotaReset(now = Date.now()) {
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hourCycle: 'h23', hour: 'numeric', minute: 'numeric', second: 'numeric' });
  const p = Object.fromEntries(fmt.formatToParts(now).map((x) => [x.type, Number(x.value)]));
  return now - (now % 1000) - ((p.hour * 60 + p.minute) * 60 + p.second) * 1000 + 86400e3;
}

// 'YYYY-MM-DD' n months before `date`; a day the shorter month lacks becomes its last day.
export function monthsAgo(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 - n + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 - n, Math.min(d, last))).toISOString().slice(0, 10);
}

// Deleting old records: a day before `cutoff` keeps only its weight (the weight graph and targets
// need it); null means nothing is left worth keeping.
export function pruneDay(day, cutoff) {
  if (day.date >= cutoff) return day;
  if (!day.weight) return null;
  return { ...newDay(day.date), weight: day.weight };
}
