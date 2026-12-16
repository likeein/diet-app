import test from 'node:test';
import assert from 'node:assert/strict';
import {
  dailyTarget, dayKcal, entryKcal, newDay, buildPrompt, dayStatus, summarize,
  dayMacros, frequentFoods, lastMealAt, goalEta, buildWeekPrompt, proteinTarget, normalizeDay, nextQuotaReset, periodDay, pruneDay, monthsAgo, bmi,
} from '../public/calc.js';

test('BMI uses the Korean adult cut-offs, and has no label under 19', () => {
  const at = (weight, age = 30) => bmi({ height: 160, age }, weight);
  assert.deepEqual(at(60), { value: 23.4, label: '과체중' });
  assert.equal(at(47).label, '저체중'); // 18.4
  assert.equal(at(47.4).label, '정상'); // 18.5
  assert.equal(at(58.6).label, '정상'); // 22.9
  assert.deepEqual(at(58.8), { value: 23, label: '과체중' }); // 22.97 shows as 23.0, so the label follows it
  assert.equal(at(64).label, '비만'); // 25.0
  assert.deepEqual(at(60, 18), { value: 23.4, label: '' });
});

test('old days lose meals, photos and period marks but keep weight', () => {
  assert.equal(monthsAgo('2026-12-14', 3), '2026-09-14');
  assert.equal(monthsAgo('2026-05-31', 3), '2026-02-28'); // no Feb 31: clamp to month end
  const meal = { id: 'a', foods: [{ name: '밥', kcal: 300 }], photo: 'data:...', status: 'done' };
  const old = { ...newDay('2026-08-01'), weight: 61, period: 'start', advice: 'x' };
  old.meals.lunch.push(meal);
  const kept = pruneDay(old, '2026-09-14');
  assert.deepEqual(kept, { ...newDay('2026-08-01'), weight: 61 });
  assert.equal(pruneDay({ ...newDay('2026-08-03'), period: 'end' }, '2026-09-14'), null);
  const empty = { ...newDay('2026-08-02') };
  empty.meals.lunch.push(meal);
  assert.equal(pruneDay(empty, '2026-09-14'), null);
  const recent = { ...newDay('2026-09-14') };
  recent.meals.lunch.push(meal);
  assert.equal(pruneDay(recent, '2026-09-14'), recent); // on or after the cutoff: untouched
});

test('period days count from the start mark, include the end day, and stop after 10 days if never ended', () => {
  const flags = { '2026-12-01': 'start', '2026-12-05': 'end', '2026-12-20': 'start' };
  assert.equal(periodDay('2026-11-30', flags), 0);
  assert.equal(periodDay('2026-12-01', flags), 1);
  assert.equal(periodDay('2026-12-05', flags), 5);
  assert.equal(periodDay('2026-12-06', flags), 0);
  assert.equal(periodDay('2026-12-29', flags), 10);
  assert.equal(periodDay('2026-12-30', flags), 0); // forgot to tap "끝": stop on its own
});

test('coach prompt mentions the period only on period days', () => {
  const base = { profile: { sex: 'f', age: 30, height: 160, weight: 60, goal: 55 }, day: newDay('2026-12-14'), target: 1300, time: '12:00', newMeal: null };
  assert.match(buildPrompt({ ...base, period: 2 }), /생리 2일째.*수분/s);
  assert.doesNotMatch(buildPrompt(base), /생리/);
  const days = [{ ...newDay('2026-12-14'), period: 'start' }, newDay('2026-12-15')];
  const week = buildWeekPrompt({ profile: base.profile, target: 1300, days, label: 'w', periodDays: { '2026-12-14': 1 } });
  assert.match(week, /\[2026-12-14\].*생리 1일째/);
  assert.doesNotMatch(week, /\[2026-12-15\][^\n]*생리/);
});

test('Gemini daily quota resets at midnight Pacific: 17:00 KST in winter, 16:00 KST in summer', () => {
  assert.equal(new Date(nextQuotaReset(Date.parse('2026-12-14T06:00:00Z'))).toISOString(), '2026-12-14T08:00:00.000Z');
  assert.equal(new Date(nextQuotaReset(Date.parse('2026-12-14T09:30:00Z'))).toISOString(), '2026-12-15T08:00:00.000Z');
  assert.equal(new Date(nextQuotaReset(Date.parse('2026-07-01T06:00:00Z'))).toISOString(), '2026-07-01T07:00:00.000Z');
});

test('normalizeDay upgrades records saved before 야식/술 slots existed', () => {
  const old = { date: '2026-12-10', meals: { breakfast: [], lunch: [{ foods: [{ name: 'x', kcal: 500 }] }], dinner: [], snack: [] }, exercise: 0 };
  const d = normalizeDay(old);
  assert.deepEqual(d.meals.latenight, []);
  assert.deepEqual(d.meals.drink, []);
  assert.deepEqual(d.skipped, []);
  assert.equal(dayKcal(d), 500);
  d.meals.drink.push({ foods: [{ name: '맥주 500cc', kcal: 185 }] });
  assert.equal(dayKcal(d), 685);
});

test('dayMacros sums grams and tolerates foods without macros', () => {
  const d = newDay('2026-12-14');
  d.meals.lunch.push({ foods: [{ name: '닭가슴살', kcal: 165, protein: 31, carbs: 0, fat: 4 }, { name: '옛 기록', kcal: 100 }] });
  assert.deepEqual(dayMacros(d), { protein: 31, carbs: 0, fat: 4 });
  assert.equal(proteinTarget(64), 77);
});

test('frequentFoods ranks by count and keeps the latest values', () => {
  const a = newDay('2026-12-10');
  a.meals.breakfast.push({ foods: [{ name: '아메리카노', kcal: 10 }, { name: '바나나', kcal: 90 }] });
  const b = newDay('2026-12-12');
  b.meals.snack.push({ foods: [{ name: '아메리카노', kcal: 15 }, { name: '', kcal: 50 }] });
  const list = frequentFoods([b, a]);
  assert.deepEqual(list.map((f) => [f.name, f.kcal, f.count]), [['아메리카노', 15, 2], ['바나나', 90, 1]]);
});

test('lastMealAt finds the latest entry across days', () => {
  const y = newDay('2026-12-13');
  y.meals.snack.push({ time: '21:10', foods: [] });
  const t = newDay('2026-12-14');
  assert.equal(lastMealAt([y, t]), '2026-12-13T21:10');
  t.meals.breakfast.push({ time: '08:05', foods: [] });
  assert.equal(lastMealAt([y, t]), '2026-12-14T08:05');
  assert.equal(lastMealAt([newDay('2026-12-14')]), null);
});

test('goalEta projects the date from a steady loss', () => {
  // 0.1 kg/day loss: 64.0 on 12-01 → 62.6 on 12-15; 6.6 kg to go → 66 days later.
  const points = [0, 7, 14].map((n) => ({ date: `2026-12-${String(1 + n).padStart(2, '0')}`, weight: 64 - n * 0.1 }));
  assert.deepEqual(goalEta(points, 56), { date: '2027-02-19', perWeek: -0.7 });
  assert.equal(goalEta(points.slice(0, 2), 56).reason, 'more-data');
  assert.equal(goalEta([{ date: '2026-12-01', weight: 60 }, { date: '2026-12-05', weight: 61 }, { date: '2026-12-09', weight: 62 }], 56).reason, 'not-losing');
  assert.equal(goalEta([{ date: '2026-12-01', weight: 55 }], 56).reason, 'reached');
});

test('buildWeekPrompt lists every day with totals', () => {
  const d = newDay('2026-12-08');
  d.water = 5;
  const p = buildWeekPrompt({ profile: { sex: 'f', age: 30, height: 162, weight: 60, goal: 54 }, target: 1400, days: [d, newDay('2026-12-09')], label: '12월 8일 ~ 12월 14일' });
  assert.match(p, /\[2026-12-08\] 총 0kcal, 단백질 0g, 운동 0kcal, 물 5잔/);
  assert.match(p, /\[2026-12-09\]/);
});

const meal = (date, kcal, extra = {}) => {
  const d = { ...newDay(date), ...extra };
  d.meals.lunch.push({ foods: [{ name: 'x', kcal }] });
  return d;
};

test('dayStatus counts exercise toward the budget and ignores empty days', () => {
  assert.equal(dayStatus(newDay('2026-12-01'), 1500), 'none');
  assert.equal(dayStatus(meal('2026-12-01', 1700), 1500), 'over');
  assert.equal(dayStatus(meal('2026-12-01', 1700, { exercise: 300 }), 1500), 'ok');
});

test('summarize averages only logged days and tracks weight change', () => {
  const days = [
    { ...newDay('2026-12-07'), weight: 64.2 },
    meal('2026-12-08', 1400),
    meal('2026-12-09', 1800, { exercise: 200, weight: 63.6 }),
  ];
  assert.deepEqual(summarize(days, 1500), { logged: 2, kept: 1, avg: 1600, exercise: 200, weightChange: -0.6 });
  assert.deepEqual(summarize([], 1500), { logged: 0, kept: 0, avg: 0, exercise: 0, weightChange: null });
});

test('dailyTarget: Mifflin-St Jeor × 1.2 − 500, rounded to 10', () => {
  assert.equal(dailyTarget({ sex: 'm', age: 30, height: 175, weight: 80 }), 1600);
});

test('dailyTarget never goes below the floor', () => {
  assert.equal(dailyTarget({ sex: 'f', age: 60, height: 150, weight: 45 }), 1200);
  assert.equal(dailyTarget({ sex: 'm', age: 70, height: 160, weight: 50 }), 1500);
});

test('dayKcal sums every slot including snacks', () => {
  const day = newDay('2026-12-14');
  day.meals.lunch.push({ foods: [{ name: '김밥', kcal: 480 }, { name: '라면', kcal: 500 }] });
  day.meals.snack.push({ foods: [{ name: '사과', kcal: 95 }] }, { foods: [] });
  assert.equal(dayKcal(day), 1075);
});

test('buildPrompt mentions skipped meals and the new meal', () => {
  const day = newDay('2026-12-14');
  day.skipped.push('breakfast');
  const p = buildPrompt({
    profile: { sex: 'f', age: 30, height: 162, weight: 60, goal: 54 },
    day,
    target: 1400,
    time: '12:40',
    newMeal: { slot: 'lunch', text: '제육볶음 정식', hasPhoto: false },
  });
  assert.match(p, /아침: 안 먹음/);
  assert.match(p, /새로 기록하는 점심:  ?"제육볶음 정식"/);
  assert.match(p, /^exercise: /m);
});

test('a photo with a note: the AI counts only what the user ate from a shared table', () => {
  const p = buildPrompt({
    profile: { sex: 'f', age: 30, height: 162, weight: 60, goal: 54 },
    day: newDay('2026-12-14'),
    target: 1400,
    time: '19:00',
    newMeal: { slot: 'dinner', text: '남편이랑 둘이 먹음, 나는 밥 반 공기', hasPhoto: true },
  });
  assert.match(p, /새로 기록하는 저녁: 첨부한 사진\. 사용자 설명: "남편이랑 둘이 먹음, 나는 밥 반 공기"/);
  assert.match(p, /여러 사람.*사용자.*먹은 양만/);
});

test('buildPrompt gives the coach the last days of exercise', () => {
  const p = buildPrompt({
    profile: { sex: 'f', age: 30, height: 162, weight: 60, goal: 54 },
    day: newDay('2026-12-14'),
    target: 1400,
    time: '18:10',
    newMeal: null,
    recent: [{ date: '2026-12-12', exercise: 420 }, { date: '2026-12-13', exercise: 0 }],
  });
  assert.match(p, /최근 운동: 12-12 420kcal, 12-13 0kcal/);
});

test('buildWeekPrompt asks for a separate exercise tip', () => {
  const p = buildWeekPrompt({ profile: { sex: 'f', age: 30, height: 162, weight: 60, goal: 54 }, target: 1400, days: [newDay('2026-12-08')], label: 'x' });
  assert.match(p, /^exercise: /m);
});

test('the coach treats the calorie target as a ceiling, not something to fill up', () => {
  const profile = { sex: 'f', age: 30, height: 162, weight: 60, goal: 54 };
  const daily = buildPrompt({ profile, day: newDay('2026-12-14'), target: 1400, time: '19:00', newMeal: null });
  const weekly = buildWeekPrompt({ profile, target: 1400, days: [newDay('2026-12-08')], label: 'x' });
  for (const p of [daily, weekly]) {
    assert.match(p, /하루 최대 섭취량 1400kcal/);
    assert.match(p, /채우라고 하지 마/);
    assert.match(p, /1000kcal/); // a very low day still gets one gentle warning
  }
  assert.match(buildPrompt({ profile: { ...profile, sex: 'm' }, day: newDay('2026-12-14'), target: 1800, time: '19:00', newMeal: null }), /1200kcal/);
  assert.doesNotMatch(daily, /부족한 단백질을 계산|목표에 더해서/);
});

test('one-decimal amounts add up without float noise', () => {
  const day = newDay('2026-12-16');
  day.meals.lunch.push({ foods: [{ name: 'a', kcal: 0.1, protein: 0.1, carbs: 10.5, fat: 1.1 }, { name: 'b', kcal: 0.2, protein: 0.2, carbs: 0.2, fat: 2.2 }] });
  assert.equal(entryKcal(day.meals.lunch[0]), 0.3);
  assert.equal(dayKcal(day), 0.3);
  assert.deepEqual(dayMacros(day), { protein: 0.3, carbs: 10.7, fat: 3.3 });
});
