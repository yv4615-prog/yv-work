"use strict";

// Deepgram's multilingual language list is useful evidence, but it is not
// reliable enough to change a caller's language on its own. In particular,
// short/noisy recordings can be hallucinated as repetitive English text.
function analyzeSpeechLanguage(alternative, transcript = "", previousLanguage = "he") {
  const text = String(transcript || "").trim();
  const normalizedPrevious = previousLanguage === "en" ? "en" : "he";
  const hebrewWords = text.match(/[\u0590-\u05FF]+/g) || [];
  const englishWords = (text.match(/[a-z]+(?:['’][a-z]+)*/gi) || []).map((word) => word.toLowerCase());
  const uniqueEnglishWords = new Set(englishWords);
  const frequencies = new Map();
  for (const word of englishWords) frequencies.set(word, (frequencies.get(word) || 0) + 1);
  const maxRepeatedWord = Math.max(0, ...frequencies.values());
  const englishLooksReliable = englishWords.length >= 3
    && uniqueEnglishWords.size >= 3
    && text.replace(/[^a-z]/gi, "").length >= 12
    && uniqueEnglishWords.size / englishWords.length >= 0.6
    && maxRepeatedWord < 3;

  let language = normalizedPrevious;
  let confidence = "low";
  let reason = "insufficient_transcript_evidence";

  if (hebrewWords.length && englishLooksReliable
      && englishWords.length >= hebrewWords.length * 2) {
    language = "en";
    confidence = "medium";
    reason = "mixed_transcript_english_dominant";
  } else if (hebrewWords.length) {
    language = "he";
    confidence = "high";
    reason = "hebrew_script";
  } else if (englishLooksReliable) {
    language = "en";
    confidence = "high";
    reason = "reliable_english_transcript";
  }

  const deepgramLanguages = Array.isArray(alternative?.languages)
    ? [...new Set(alternative.languages.map((value) => String(value || "").toLowerCase()).filter(Boolean))].slice(0, 4)
    : [];

  return { language, confidence, reason, deepgramLanguages };
}

function detectSpeechLanguage(alternative, transcript = "", previousLanguage = "he") {
  return analyzeSpeechLanguage(alternative, transcript, previousLanguage).language;
}

module.exports = { analyzeSpeechLanguage, detectSpeechLanguage };
