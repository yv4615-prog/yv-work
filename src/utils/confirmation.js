"use strict";

function normalizeConfirmation(value) {
  return String(value || "").toLowerCase()
    .replace(/\p{M}/gu, "")
    .replace(/[םןץףך]/g, (c) => ({ "ם": "מ", "ן": "נ", "ץ": "צ", "ף": "פ", "ך": "כ" }[c]))
    .replace(/[^א-תa-z0-9\s]/g, " ")
    .replace(/\s+/g, " ").trim();
}

const AFFIRMATIVE_TOKENS = new Set([
  "כן", "אשר", "אישור", "מאשר", "מאשרת", "מאשרים", "מאשרות",
  "מסכים", "מסכימה", "מסכימים", "מסכימות", "בהחלט", "נכון", "yes", "confirm", "confirmed"
].map(normalizeConfirmation));
const NEGATIVE_TOKENS = new Set([
  "לא", "אל", "בלי", "בטל", "ביטול", "מסרב", "מסרבת", "אינני", "איני", "no", "not", "never", "cancel"
].map(normalizeConfirmation));

// Destructive actions accept only a short, unambiguous affirmative utterance.
// Negation always wins; arbitrary surrounding words make the answer ambiguous.
function hasNegationBeforePhrase(value, phrases = []) {
  const normalized = normalizeConfirmation(value);
  if (!normalized) return false;
  const negations = new Set(["לא", "אל", "שלא", "בלי", "איני", "אינני", "no", "not", "never", "dont"]);
  for (const phrase of phrases) {
    const target = normalizeConfirmation(phrase);
    if (!target) continue;
    const index = normalized.indexOf(target);
    if (index < 0) continue;
    const prefixTokens = normalized.slice(0, index).trim().split(" ").filter(Boolean);
    if (prefixTokens.slice(-4).some((token) => negations.has(token))) return true;
  }
  return false;
}

function isExplicitAffirmativeConfirmation(value) {
  const normalized = normalizeConfirmation(value);
  if (!normalized) return false;
  const tokens = normalized.split(" ");
  if (tokens.some((token) => NEGATIVE_TOKENS.has(token))) return false;
  return tokens.some((token) => AFFIRMATIVE_TOKENS.has(token)) &&
    tokens.every((token) => AFFIRMATIVE_TOKENS.has(token) || ["אני", "את", "אתה"].includes(token));
}

module.exports = { normalizeConfirmation, hasNegationBeforePhrase, isExplicitAffirmativeConfirmation };
