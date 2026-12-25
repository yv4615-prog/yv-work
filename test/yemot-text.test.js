const test = require("node:test");
const assert = require("node:assert/strict");
const { sanitizeYemotText } = require("../src/utils/yemot-text");

test("sanitizeYemotText removes characters that can break Yemot commands", () => {
  const dirty = "שלום, {עולם} [בדיקה] a=b&c=d / (x) \"q\" 'r' ok.";
  const clean = sanitizeYemotText(dirty);
  for (const ch of [",", "{", "}", "[", "]", "=", "&", "/", "(", ")", '"', "'", "."]) {
    assert.equal(clean.includes(ch), false, `character ${ch} must be removed`);
  }
  assert.ok(clean.includes("שלום"));
  assert.ok(clean.includes("עולם"));
});

test("sanitizeYemotText collapses whitespace and newlines", () => {
  assert.equal(sanitizeYemotText("  שלום \n\n  עולם\r\nטוב  "), "שלום עולם טוב");
});

test("sanitizeYemotText applies an optional length limit", () => {
  assert.equal(sanitizeYemotText("אבגדהוזחטי", 5), "אבגדה");
  assert.equal(sanitizeYemotText("abc def ghi", 4), "abc");
});

test("sanitizeYemotText never speaks the old creator identity", () => {
  assert.equal(sanitizeYemotText("נוצרתי על ידי אבי המזרחי כדי לעזור לך"), "נוצרתי על ידי yv ai כדי לעזור לך");
  assert.equal(sanitizeYemotText("נוצרתי על ידי אב המזרחי"), "נוצרתי על ידי yv ai");
});

test("sanitizeYemotText tolerates empty and non-string input", () => {
  assert.equal(sanitizeYemotText(null), "");
  assert.equal(sanitizeYemotText(undefined), "");
  assert.equal(sanitizeYemotText(12345), "12345");
});

test("empty recording prompt is a short beep file, never a spoken cue or empty read", () => {
  const { createAudioService } = require("../src/services/media");
  const svc = createAudioService({
    axios: {}, ffmpeg: null, workDir: "/tmp",
    sanitizeYemotText: (t, n) => String(t || "").slice(0, n || 500),
    safeErrorMeta: () => ({})
  });
  const res = { set() {}, send(s) { this.out = s; return s; } };
  svc.sendYemotReadResponse(res, "", "path_3");
  assert.equal(res.out, "read=f-/1/pbeep=path_3,,record,/Transcription,,no");
  assert.equal(res.out.includes("מקשיב"), false);
});

test("empty TTS file is detected by size and text is resent up to two retries", async () => {
  const { createAudioService } = require("../src/services/media");
  let calls = 0;
  const svc = createAudioService({
    axios: { get: async () => { calls++; return { data: Buffer.alloc(10) }; } },
    ffmpeg: null, workDir: "/tmp",
    sanitizeYemotText: (t, n) => String(t || "").slice(0, n || 500),
    safeErrorMeta: () => ({})
  });
  assert.equal(svc.isUsableTtsSize(0), false);
  assert.equal(svc.isUsableTtsSize(100), false);
  assert.equal(svc.isUsableTtsSize(5000), true);
  const result = await svc.generateAndUploadGoogleTts("שלום עולם", "token", "testfile", "1", "he");
  assert.equal(result, false);
  assert.equal(calls, 3);
});
