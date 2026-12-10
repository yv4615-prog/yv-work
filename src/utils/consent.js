"use strict";

function normalizeConsentText(text) {
  return String(text || "")
    .replace(/[\u0591-\u05C7]/g, "")
    .replace(/[,.?!:;'"״׳_\-*~#–—&?=<>/()[\]{}]/g, " ")
    .replace(/ם/g, "מ")
    .replace(/ן/g, "נ")
    .replace(/ץ/g, "צ")
    .replace(/ף/g, "פ")
    .replace(/ך/g, "כ")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

// Consent must be explicit: avoid fuzzy matches that can turn words like "אולי" into "yes".
function parseConsentAnswer(text) {
  const norm = normalizeConsentText(text);
  if (!norm) return null;

  const noWords = ["לא", "ולא", "אל", "ואל", "לאא", "מסרב", "מסרבת", "no", "nope", "nah"].map(normalizeConsentText);
  // Do not treat the single Hebrew letter "כ" or approximate speech as consent.
  const yesWords = ["כן", "כנ", "בטח", "מאשר", "מאשרת", "מסכים", "מסכימה", "אישור", "בסדר", "אוקי", "אוקיי", "נכון", "ברור", "כמובן", "יאללה", "yes", "yeah", "yep", "ok", "okay", "sure"].map(normalizeConsentText);
  const words = norm.split(" ").filter(Boolean);
  const no = words.some((word) => noWords.includes(word));
  const yes = words.some((word) => yesWords.includes(word));

  if (no && !yes) return "no";
  if (yes && !no) return "yes";
  return null;
}

function resolveConsentAction({ consentStatus, decision, pending }) {
  if (consentStatus === "accepted") return "continue";
  if (consentStatus === "withdrawal_pending") return "recover_withdrawal";
  // An explicit yes/no is sufficient even if the in-memory prompt state expired
  // or the server restarted between the prompt and the caller's answer.
  if (decision === "yes") return "accept";
  if (decision === "no") return "decline";
  return pending ? "clarify" : "ask";
}

module.exports = { normalizeConsentText, parseConsentAnswer, resolveConsentAction };
