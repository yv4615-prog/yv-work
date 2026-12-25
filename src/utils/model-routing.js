"use strict";

// Smart model by default for content questions: most phone turns are short
// Hebrew questions and the lite model understood them noticeably worse.
// Fast model only for greetings, yes/no and truly trivial turns.
const SMART_CUES = [
  "למה", "איך עובד", "איך זה עובד", "הסבר", "תסביר", "נתח", "תנתח",
  "השווה", "תשווה", "יתרונות וחסרונות", "מה דעתך", "תכנן", "תתכנן",
  "פתור", "תפתור", "חשב", "תחשב", "קוד", "תכנות", "אסטרטגיה",
  "שלב אחרי שלב", "צעד אחרי צעד", "מה עדיף", "איזה עדיף", "המלץ",
  "why", "explain", "compare", "analyze", "analyse", "plan", "solve",
  "calculate", "pros and cons", "step by step", "which is better"
];

const TRIVIAL = /^(שלום|היי|הלו|בוקר טוב|ערב טוב|לילה טוב|מה שלומך|מה נשמע|תודה|תודה רבה|כן|לא|אוקיי|אוקי|בסדר|טוב|יופי|מעולה|להתראות|ביי|מה השעה|איזה יום היום|hello|hi|hey|thanks|thank you|yes|no|ok|okay|bye|good morning|good evening)[.!? ]*$/i;

function routeModel({ text = "", deep = false, profile = false, summary = false, recall = false, fastModel, smartModel } = {}) {
  const clean = String(text || "").trim();
  const trivial = !deep && !profile && !summary && !recall && TRIVIAL.test(clean);
  return trivial
    ? { model: fastModel, tier: "fast" }
    : { model: smartModel, tier: "smart" };
}

module.exports = { routeModel, SMART_CUES };
