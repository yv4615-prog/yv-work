"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { analyzeSpeechLanguage, detectSpeechLanguage } = require("../src/utils/speech-language");

test("detects a clear Hebrew utterance even when Deepgram reports English", () => {
  assert.equal(detectSpeechLanguage({ languages: ["en"] }, "שלום, מה נשמע?", "he"), "he");
});

test("detects a clear English utterance", () => {
  assert.equal(detectSpeechLanguage({ languages: ["he"] }, "Hello, how are you doing today?", "he"), "en");
});

test("keeps Hebrew for short ambiguous English-like transcripts", () => {
  assert.equal(detectSpeechLanguage({ languages: ["en"] }, "Good morning", "he"), "he");
  assert.equal(detectSpeechLanguage({ languages: ["en"] }, "Ma'am, I'm I'm I'm I'ma call you.", "he"), "he");
});

test("preserves a previously established English conversation for short replies", () => {
  assert.equal(detectSpeechLanguage({ languages: ["he"] }, "Yes", "en"), "en");
});

test("uses the dominant language in a mixed utterance when English is clearly dominant", () => {
  assert.equal(detectSpeechLanguage({ languages: ["he", "en"] }, "Hello, can you help me שלום?", "he"), "en");
});

test("prefers Hebrew when a mixed utterance is not clearly English-dominant", () => {
  assert.equal(detectSpeechLanguage({ languages: ["en", "he"] }, "שלום, can you help?", "en"), "he");
});

test("exposes a non-sensitive reason and confidence for telemetry", () => {
  const result = analyzeSpeechLanguage({ languages: ["en"] }, "Ma'am, I'm I'm I'm I'ma call you.", "he");
  assert.equal(result.language, "he");
  assert.equal(result.confidence, "low");
  assert.equal(result.reason, "insufficient_transcript_evidence");
  assert.deepEqual(result.deepgramLanguages, ["en"]);
});
