"use strict";

// Deepgram Nova-3 multilingual returns detected languages ordered by word count.
// Use the dominant supported conversation language for Gemini instructions and TTS.
function detectSpeechLanguage(alternative, transcript = "") {
  const detected = Array.isArray(alternative?.languages)
    ? alternative.languages.map((value) => String(value || "").toLowerCase())
    : [];

  const primary = detected.find((language) => language === "he" || language.startsWith("he-") || language === "en" || language.startsWith("en-"));
  if (primary) return primary.startsWith("en") ? "en" : "he";

  const text = String(transcript || "");
  const hebrewCount = (text.match(/[\u0590-\u05FF]/g) || []).length;
  const englishCount = (text.match(/[a-z]/gi) || []).length;
  if (englishCount > hebrewCount) return "en";
  return "he";
}

module.exports = { detectSpeechLanguage };
