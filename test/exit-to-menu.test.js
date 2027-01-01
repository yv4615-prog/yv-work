"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createAssistantTools } = require("../src/services/assistant");

// Same normalization as src/server.js (not exported from there).
const normalizeText = (text) => {
  if (!text) return "";
  return text
    .replace(/[\u0591-\u05C7]/g, "")
    .replace(/[,.?!:;'"״׳`_\-*~#–—&?=<>/()\\[\]{}]/g, " ")
    .replace(/ם/g, "מ")
    .replace(/ן/g, "נ")
    .replace(/ץ/g, "צ")
    .replace(/ף/g, "פ")
    .replace(/ך/g, "כ")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
};

function makeTools() {
  return createAssistantTools({
    axios: null,
    config: {},
    supabase: null,
    safeErrorMeta: (e) => String((e && e.message) || e),
    normalizeText,
    normalizePhone: (s) => s,
    callGeminiSimple: async () => null,
    generateAndUploadGoogleTts: async () => null,
    sendYemotFileResponse: async () => null,
    sendYemotTtsResponse: async () => null,
    GEMINI_DEFAULT_MODEL: "x",
    GEMINI_FAST_MODEL: "x",
    GEMINI_SMART_MODEL: "x",
    ADMIN_PHONE: "",
    ADMIN_PASSWORD: "",
    localBannedUsers: new Map()
  });
}

test("detectExitToMainMenu treats a bare 'אפס' / '0' as an exit to the main menu", () => {
  const { detectExitToMainMenu } = makeTools();
  assert.equal(detectExitToMainMenu(normalizeText("אפס"))?.reason, "bare_exit_request");
  assert.equal(detectExitToMainMenu(normalizeText("0"))?.reason, "bare_exit_request");
  assert.equal(detectExitToMainMenu(normalizeText("אפס."))?.reason, "bare_exit_request");
  assert.equal(detectExitToMainMenu(normalizeText("צא"))?.reason, "bare_exit_request");
  assert.equal(detectExitToMainMenu(normalizeText("להתראות"))?.reason, "bare_exit_request");
});

test("detectExitToMainMenu matches explicit exit phrases", () => {
  const { detectExitToMainMenu } = makeTools();
  assert.equal(detectExitToMainMenu(normalizeText("חזרה לתפריט הראשי"))?.reason, "explicit_exit_request");
  assert.equal(detectExitToMainMenu(normalizeText("חזור לתפריט"))?.reason, "explicit_exit_request");
  assert.equal(detectExitToMainMenu(normalizeText("איך חוזרים לתפריט הראשי"))?.reason, "explicit_exit_request");
  assert.equal(detectExitToMainMenu(normalizeText("סיים את השיחה"))?.reason, "explicit_exit_request");
  assert.equal(detectExitToMainMenu(normalizeText("צא מהשיחה"))?.reason, "explicit_exit_request");
});

test("detectExitToMainMenu does not treat numbers, questions or repeat as an exit", () => {
  const { detectExitToMainMenu } = makeTools();
  // "אפס מעלות" is a temperature, not an exit.
  assert.equal(detectExitToMainMenu(normalizeText("אפס מעלות")), null);
  assert.equal(detectExitToMainMenu(normalizeText("מה מזג האוויר")), null);
  assert.equal(detectExitToMainMenu(normalizeText("תחפש לי באינטרנט כמה עולה דלק")), null);
  // Repeat is a different control command, not an exit.
  assert.equal(detectExitToMainMenu(normalizeText("תחזור על התשובה")), null);
  assert.equal(detectExitToMainMenu(normalizeText("חפש לי שיר")), null);
  assert.equal(detectExitToMainMenu(normalizeText("מה השעה")), null);
});
