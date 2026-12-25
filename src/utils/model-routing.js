"use strict";

// Fast model for simple turns, smart model when the turn needs reasoning.
// Deterministic and cheap: no extra model call just to route.
const SMART_CUES = [
  "למה", "איך עובד", "איך זה עובד", "הסבר", "תסביר", "נתח", "תנתח",
  "השווה", "תשווה", "יתרונות וחסרונות", "מה דעתך", "תכנן", "תתכנן",
  "פתור", "תפתור", "חשב", "תחשב", "קוד", "תכנות", "אסטרטגיה",
  "שלב אחרי שלב", "צעד אחרי צעד", "מה עדיף", "איזה עדיף", "המלץ",
  "why", "explain", "compare", "analyze", "analyse", "plan", "solve",
  "calculate", "pros and cons", "step by step", "which is better"
];

function routeModel({ text = "", deep = false, profile = false, summary = false, recall = false, fastModel, smartModel } = {}) {
  const clean = String(text || "").trim();
  const words = clean.split(/\s+/).filter(Boolean).length;
  const lower = clean.toLowerCase();
  const smart = Boolean(
    deep || profile || summary || recall ||
    words > 35 ||
    SMART_CUES.some((cue) => lower.includes(cue))
  );
  return { model: smart ? smartModel : fastModel, tier: smart ? "smart" : "fast" };
}

module.exports = { routeModel, SMART_CUES };
