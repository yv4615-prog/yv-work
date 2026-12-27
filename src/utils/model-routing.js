"use strict";

// Smart model by default for content questions. Since 2026-12-25 the smart
// default is the lightest model (gemini-3.5-flash-lite): the heavier flash
// model hangs via Interactions from the Oracle IP and burned the whole AI
// budget, so the fallback never got a chance. Fast model only for
// greetings, yes/no and truly trivial turns.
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

// Split one AI turn budget so a hanging primary model can never starve the
// fallback: the primary may spend at most primaryMs, and fallbackMs stays
// reserved for the retry. The primary always keeps at least minPrimaryMs
// (when the total budget is that small there is nothing left to reserve).
function splitAiBudget({ totalMs, reserveMs = 8000, minPrimaryMs = 1500 } = {}) {
  const total = Math.max(0, Number(totalMs) || 0);
  const reserve = Math.max(0, Number(reserveMs) || 0);
  const minPrimary = Math.max(0, Number(minPrimaryMs) || 0);
  const fallbackMs = Math.max(0, Math.min(reserve, total - minPrimary));
  return { primaryMs: total - fallbackMs, fallbackMs };
}

module.exports = { routeModel, SMART_CUES, splitAiBudget };
