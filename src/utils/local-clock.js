"use strict";

// Clock questions are answered locally from the server clock. They must
// never depend on a model key, quota, or transcription phrasing variants
// such as "מהשעה" (one word) or "מהי השעה".
// Input is normalized text (punctuation removed, final letters folded).
function detectLocalClockQuestion(norm) {
  const text = String(norm || "").trim().replace(/\s+/g, " ");
  if (!text) return null;
  const prefix = "(?:רוני )?(?:תגיד לי |אמור לי |תאמר לי |תגידי לי )?";
  const suffix = "(?: עכשיו| כרגע| בבקשה| עכשיו בבקשה)?";
  if (new RegExp(`^${prefix}(?:מה|כמה|מהי|מהו) ?ה?שעה${suffix}$`).test(text)) return "time";
  if (new RegExp(`^${prefix}השעה (?:כמה|מה)${suffix}$`).test(text)) return "time";
  if (new RegExp(`^${prefix}מה הזמן${suffix}$`).test(text)) return "time";
  if (text === "מהשעה") return "time";
  if (new RegExp(`^${prefix}(?:מה|איזה) ה?תאריך(?: היום| עכשיו)?$`).test(text)) return "date";
  if (/^מה היום בתאריך$/.test(text)) return "date";
  if (new RegExp(`^${prefix}איזה יום (?:היום|זה|הוא)$`).test(text)) return "weekday";
  if (new RegExp(`^${prefix}מה ה?יום(?: היום)?$`).test(text)) return "weekday";
  return null;
}

module.exports = { detectLocalClockQuestion };
