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

function makeTools(axiosStub) {
  return createAssistantTools({
    axios: axiosStub,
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

test("detectSearchIntent matches explicit online requests", () => {
  const { detectSearchIntent } = makeTools(null);
  const found = detectSearchIntent(normalizeText("תחפש לי באינטרנט כמה עולה דלק"));
  assert.equal(found?.reason, "explicit_online_request");
  assert.equal(detectSearchIntent(normalizeText("מה מזג האוויר")), null);
  assert.equal(detectSearchIntent(normalizeText("ספר לי בדיחה")), null);
});

test("detectSearchIntent treats a bare 'search for me' as a search request", () => {
  const { detectSearchIntent } = makeTools(null);
  assert.equal(detectSearchIntent(normalizeText("תחפש לי"))?.reason, "bare_search_request");
  assert.equal(detectSearchIntent(normalizeText("חפש לי"))?.reason, "bare_search_request");
  assert.equal(detectSearchIntent(normalizeText("תחפש"))?.reason, "bare_search_request");
  assert.equal(detectSearchIntent(normalizeText("חפש"))?.reason, "bare_search_request");
  // Looking for a physical object is not a web search.
  assert.equal(detectSearchIntent(normalizeText("חפש את המפתח שלי")), null);
  // A bare request with an object is not a bare request: "find me a song"
  // is a song request, not a web search.
  assert.equal(detectSearchIntent(normalizeText("חפש לי שיר")), null);
});

test("getWeatherText returns real weather text from Open-Meteo", async () => {
  const axiosStub = {
    get: async (url) => {
      if (url.includes("geocoding-api")) {
        return { data: { results: [{ name: "ירושלים", latitude: 31.77, longitude: 35.21 }] } };
      }
      return { data: { current: { temperature_2m: 12.2, apparent_temperature: 10.1, weather_code: 2 } } };
    }
  };
  const { getWeatherText } = makeTools(axiosStub);
  assert.equal(
    await getWeatherText("ירושלים"),
    "בירושלים יש כעת 12 מעלות, מרגיש כמו 10, מעונן חלקית"
  );
});

test("getWeatherText handles an unknown city and a missing forecast", async () => {
  const noCity = { get: async () => ({ data: { results: [] } }) };
  assert.equal(
    await makeTools(noCity).getWeatherText("עיר שלא קיימת"),
    "לא מצאתי את העיר עיר שלא קיימת. נסה לומר את השם בצורה אחרת"
  );
  const noForecast = {
    get: async (url) => (url.includes("geocoding-api")
      ? { data: { results: [{ name: "ירושלים", latitude: 31.77, longitude: 35.21 }] } }
      : { data: {} })
  };
  assert.equal(
    await makeTools(noForecast).getWeatherText("ירושלים"),
    "לא הצלחתי לקבל את מזג האוויר כרגע"
  );
});
