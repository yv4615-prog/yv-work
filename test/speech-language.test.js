"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { detectSpeechLanguage } = require("../src/utils/speech-language");

test("uses Deepgram's dominant Hebrew language for a Hebrew utterance", () => {
  assert.equal(detectSpeechLanguage({ languages: ["he"] }, "שלום, מה נשמע"), "he");
});

test("uses Deepgram's dominant English language for an English utterance", () => {
  assert.equal(detectSpeechLanguage({ languages: ["en"] }, "Hello, how are you?"), "en");
});

test("uses the dominant language when Hebrew and English are mixed", () => {
  assert.equal(detectSpeechLanguage({ languages: ["en", "he"] }, "Hello שלום"), "en");
  assert.equal(detectSpeechLanguage({ languages: ["he", "en"] }, "שלום hello"), "he");
});

test("falls back to script detection when Deepgram omits language metadata", () => {
  assert.equal(detectSpeechLanguage({}, "Good morning"), "en");
  assert.equal(detectSpeechLanguage({}, "בוקר טוב"), "he");
});
