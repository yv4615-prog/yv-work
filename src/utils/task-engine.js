"use strict";

const TIME_ZONE = "Asia/Jerusalem";
const WEEKDAYS = {
  "ראשונ": 0, "שני": 1, "שלישי": 2, "רביעי": 3,
  "חמישי": 4, "שישי": 5, "שבת": 6
};
const NUMBER_WORDS = {
  "אחת": 1, "אחד": 1, "שתיים": 2, "שניים": 2, "שלוש": 3, "שלושה": 3,
  "ארבע": 4, "ארבעה": 4, "חמש": 5, "חמישה": 5, "שש": 6, "שישה": 6,
  "שבע": 7, "שבעה": 7, "שמונה": 8, "תשע": 9, "תשעה": 9, "עשר": 10,
  "עשרה": 10, "אחת עשרה": 11, "אחד עשר": 11, "שתים עשרה": 12, "שנים עשר": 12
};
const TASK_TRIGGER = /(?:תזכירי?\s+לי|תזכור\s+לי|תוסיף\s+משימה|שמור\s+לי\s+משימה|אני\s+צריכ(?:ה|ך)\s+לזכור|אני\s+רוצה\s+שתזכיר\s+לי)\s+(.+)/i;

function normalizeTaskText(value) {
  return String(value || "").replace(/[\u0591-\u05C7]/g, "")
    .replace(/[םןץףך]/g, (c) => ({ "ם": "מ", "ן": "נ", "ץ": "צ", "ף": "פ", "ך": "כ" }[c]))
    .toLowerCase().replace(/[^\u0590-\u05ffa-z0-9\s:./-]/gi, " ").replace(/\s+/g, " ").trim();
}
function israelParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit",
    weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  }).formatToParts(date);
  const value = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const weekdays = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return { year: Number(value.year), month: Number(value.month), day: Number(value.day),
    weekday: weekdays[value.weekday], hour: Number(value.hour), minute: Number(value.minute) };
}
function addCalendarDays(parts, days) {
  const d = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}
function addCalendarMonths(parts, months) {
  const first = new Date(Date.UTC(parts.year, parts.month - 1 + months, 1));
  const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return {
    year: first.getUTCFullYear(),
    month: first.getUTCMonth() + 1,
    day: Math.min(parts.day, lastDay)
  };
}
function localIsraelToUtc({ year, month, day, hour = 9, minute = 0 }) {
  const target = Date.UTC(year, month - 1, day, hour, minute);
  let guess = target;
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
  });
  for (let i = 0; i < 4; i++) {
    const parts = Object.fromEntries(formatter.formatToParts(new Date(guess)).map((p) => [p.type, p.value]));
    const represented = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day),
      Number(parts.hour), Number(parts.minute), Number(parts.second));
    const delta = target - represented;
    if (!delta) break;
    guess += delta;
  }
  return new Date(guess);
}
function parseHebrewDateTime(input, now = new Date()) {
  const text = normalizeTaskText(input);
  const today = israelParts(now);
  let date = null;
  let dateMatched = false;
  if (/(?:^|\s)מחרתיימ(?:\s|$)/.test(text)) { date = addCalendarDays(today, 2); dateMatched = true; }
  else if (/(?:^|\s)מחר(?:\s|$)/.test(text)) { date = addCalendarDays(today, 1); dateMatched = true; }
  else if (/(?:^|\s)היום(?:\s|$)/.test(text)) { date = { year: today.year, month: today.month, day: today.day }; dateMatched = true; }

  const relativeWeeks = text.match(/בעוד\s+(שבוע|שבועיימ)(?:\s|$)/);
  const relativeMonth = text.match(/(?:^|\s)בעוד\s+(חודש|חודשיימ)(?:\s|$)/);
  const relative = text.match(/בעוד\s+(מספר|\d+|אחד|אחת|שני|שתיימ|שלוש|ארבע|חמש|שש|שבע|שמונה|תשע|עשר)\s*(ימימ|יומ|שבועות?|חודש(?:ימ)?)/);
  if (!date && relativeWeeks) {
    date = addCalendarDays(today, relativeWeeks[1] === "שבועיימ" ? 14 : 7);
    dateMatched = true;
  } else if (!date && relativeMonth) {
    date = addCalendarMonths(today, relativeMonth[1] === "חודשיימ" ? 2 : 1);
    dateMatched = true;
  }
  if (!date && relative) {
    const words = { "מספר": 1, "אחד": 1, "אחת": 1, "שני": 2, "שתיימ": 2, "שלוש": 3, "ארבע": 4, "חמש": 5, "שש": 6, "שבע": 7, "שמונה": 8, "תשע": 9, "עשר": 10, "שבוע": 1, "שבועיימ": 2 };
    const amount = Number(relative[1]) || words[relative[1]] || 1;
    const unit = relative[2];
    if (/שבוע/.test(unit)) date = addCalendarDays(today, amount * 7);
    else if (/חודש/.test(unit)) date = addCalendarMonths(today, amount);
    else date = addCalendarDays(today, amount);
    dateMatched = true;
  }

  if (!date) {
    const numeric = text.match(/(?:בתאריך\s*)?(\d{1,2})[./-](\d{1,2})(?:[./-](\d{2,4}))?/);
    if (numeric) {
      let year = numeric[3] ? Number(numeric[3]) : today.year;
      if (year < 100) year += 2000;
      date = { year, month: Number(numeric[2]), day: Number(numeric[1]) };
      const candidateDate = new Date(Date.UTC(year, date.month - 1, date.day));
      const isRealDate = date.month >= 1 && date.month <= 12 && date.day >= 1 && date.day <= 31 &&
        candidateDate.getUTCFullYear() === year && candidateDate.getUTCMonth() + 1 === date.month &&
        candidateDate.getUTCDate() === date.day;
      if (!isRealDate) date = null;
      else if (!numeric[3] && candidateDate.getTime() < Date.UTC(today.year, today.month - 1, today.day)) date.year++;
      dateMatched = Boolean(date);
    }
  }

  if (!date) {
    const weekdayMatch = text.match(/(?:ביום\s+)?(ראשונ|שני|שלישי|רביעי|חמישי|שישי|שבת)/);
    if (weekdayMatch) {
      const target = WEEKDAYS[weekdayMatch[1]];
      let days = (target - today.weekday + 7) % 7;
      if (days === 0) days = 7;
      date = addCalendarDays(today, days);
      dateMatched = true;
    }
  }

  if (!dateMatched) return { dueAt: null, dateMatched: false, needsDate: true, timezone: TIME_ZONE };

  let hour = 9, minute = 0;
  const numericTime = text.match(/בשעה\s*(\d{1,2})(?::(\d{2}))?/) ||
    text.match(/(\d{1,2})(?::(\d{2}))?\s*(בבוקר|בערב|בלילה|אחר\s*הצהריים|אחהצ)/);
  const wordTime = text.match(/בשעה\s*(אחת עשרה|אחד עשר|שתים עשרה|שנים עשר|אחת|אחד|שתיים|שניים|שלוש|שלושה|ארבע|ארבעה|חמש|חמישה|שש|שישה|שבע|שבעה|שמונה|תשע|תשעה|עשר|עשרה)/);
  if (numericTime) {
    hour = Number(numericTime[1]); minute = Number(numericTime[2] || 0);
    const period = numericTime[3] || (text.match(/בבוקר|בערב|בלילה|אחר הצהריים|אחהצ/) || [])[0] || "";
    if (hour > 23 || minute > 59) return { dueAt: null, dateMatched: true, invalidTime: true, needsDate: false, timezone: TIME_ZONE };
    if (/בערב|בלילה|אחר|אחה/.test(period) && hour < 12) hour += 12;
    if (/בבוקר/.test(period) && hour === 12) hour = 0;
  } else if (wordTime) {
    hour = NUMBER_WORDS[wordTime[1]] || 9;
    if (/בערב|בלילה|אחהצ|אחר הצהריים/.test(text) && hour < 12) hour += 12;
  } else if (/בערב/.test(text)) hour = 19;
  else if (/בלילה/.test(text)) hour = 21;
  else if (/בבוקר/.test(text)) hour = 9;
  else if (/אחר הצהריים|אחהצ/.test(text)) hour = 15;

  const due = localIsraelToUtc({ ...date, hour, minute });
  if (due.getTime() <= now.getTime()) {
    if (/(?:^|\s)היום(?:\s|$)/.test(text)) return { dueAt: null, dateMatched: true, past: true, needsDate: false, timezone: TIME_ZONE };
    return { dueAt: null, dateMatched: true, past: true, needsDate: false, timezone: TIME_ZONE };
  }
  return { dueAt: due.toISOString(), dateMatched: true, needsDate: false, timezone: TIME_ZONE, local: { ...date, hour, minute } };
}
function stripDateAndTime(text) {
  return String(text || "").replace(/(?:ביום\s+)?(?:ראשון|שני|שלישי|רביעי|חמישי|שישי|שבת)/g, " ")
    .replace(/מחרתיים|מחר|היום/g, " ")
    .replace(/בעוד\s+(?:מספר|\d+|אחד|אחת|שני|שתיים|שלוש|ארבע|חמש|שש|שבע|שמונה|תשע|עשר)\s*(?:ימים?|יום|שבועות?|חודשים?)/g, " ")
    .replace(/בעוד\s+(?:שבוע|שבועיים|חודש)/g, " ")
    .replace(/(?:בתאריך\s*)?\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?/g, " ")
    .replace(/(?:בשעה\s*)?\d{1,2}(?::\d{2})?\s*(?:בבוקר|בערב|בלילה|אחר\s*הצהריים|אחהצ)?/g, " ")
    .replace(/בשעה\s*(?:אחת עשרה|אחד עשר|שתים עשרה|שנים עשר|אחת|אחד|שתיים|שניים|שלוש|שלושה|ארבע|ארבעה|חמש|חמישה|שש|שישה|שבע|שבעה|שמונה|תשע|תשעה|עשר|עשרה)/g, " ")
    .replace(/\b(?:בבוקר|בערב|בלילה|אחר הצהריים|אחהצ)\b/g, " ")
    .replace(/\s+/g, " ").replace(/^[\s,.-]+|[\s,.-]+$/g, "").trim();
}
function parseTaskRequest(input, now = new Date()) {
  const raw = String(input || "").trim();
  const match = raw.match(TASK_TRIGGER);
  if (!match) return null;
  const date = parseHebrewDateTime(raw, now);
  const title = stripDateAndTime(match[1]).replace(/^(?:שביום|ליום)\s+/, "").trim();
  if (title.length < 3) return null;
  return { title: title.slice(0, 240), dueAt: date.dueAt, needsDate: date.needsDate,
    invalidTime: Boolean(date.invalidTime), past: Boolean(date.past), timezone: TIME_ZONE };
}
function parseTaskAction(input) {
  const text = String(input || "").trim();
  const normalized = normalizeTaskText(text);
  if (/^(?:כן|כן תשמור|אשר|מאשר|מאשרת|שמור|בסדר|יאללה|נכון)$/.test(normalized)) return { type: "yes" };
  if (/^(?:לא|בטל|ביטול|עזוב|עזבי|אל תשמור|לא תודה)$/.test(normalized)) return { type: "no" };
  if (/^(?:כן|ברור|בטח|תשלח|תתקשר|צינתוק|כן צינתוק)$/.test(normalized)) return { type: "reminder_yes" };
  if (/^(?:לא|לא תודה|בלי צינתוק|אל תתקשר)$/.test(normalized)) return { type: "reminder_no" };
  return null;
}
module.exports = { TIME_ZONE, normalizeTaskText, israelParts, localIsraelToUtc, parseHebrewDateTime, parseTaskRequest, parseTaskAction, stripDateAndTime };
