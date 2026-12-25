"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { routeModel } = require("../src/utils/model-routing");
const { hasExplicitIntent } = require("../src/services/action-mode");
const { createAudioService } = require("../src/services/media");

test("model routing: fast for simple, smart for complex", () => {
  const models = { fastModel: "fast", smartModel: "smart" };
  assert.equal(routeModel({ text: "מה השעה", ...models }).model, "fast");
  assert.equal(routeModel({ text: "שלום", ...models }).model, "fast");
  assert.equal(routeModel({ text: "מה זה חוק הוק", ...models }).model, "smart");
  assert.equal(routeModel({ text: "למה השמיים כחולים", ...models }).model, "smart");
  assert.equal(routeModel({ text: "ספר לי", deep: true, ...models }).model, "smart");
  assert.equal(routeModel({ text: Array(40).fill("מילה").join(" "), ...models }).model, "smart");
});

test("web search only on explicit online request", () => {
  assert.equal(hasExplicitIntent("web_search", "חפש לי באינטרנט מה חדש"), true);
  assert.equal(hasExplicitIntent("web_search", "בדוק באינטרנט את המחיר"), true);
  assert.equal(hasExplicitIntent("web_search", "מה חדשות היום"), false);
  assert.equal(hasExplicitIntent("web_search", "חפש לי שיר"), false);
  assert.equal(hasExplicitIntent("web_search", "כמה עולה היום דולר"), false);
});

test("voice handler checks consent once and does not await background saves", () => {
  const src = fs.readFileSync(path.join(__dirname, "../src/routes/voice.js"), "utf8");
  assert.equal((src.match(/supabase\.getConsent\(/g) || []).length, 1);
  assert.ok(!src.includes("await conversationSavePromise"));
  assert.ok(!src.includes("await persistCurrentSession"));
});

test("TTS cache reuses uploaded file for repeated short answer", async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "roni-tts-"));
  let gets = 0, posts = 0;
  const axios = {
    get: async () => { gets++; return { data: Buffer.alloc(4096, 7) }; },
    post: async () => { posts++; return { data: { messageCode: "0", size: 160000, path: "x" } }; }
  };
  const ffmpeg = () => {
    const chain = {};
    for (const m of ["noVideo","audioCodec","audioChannels","audioFrequency","format","input","inputOptions","outputOptions"]) chain[m] = () => chain;
    chain.on = (event, cb) => { if (event === "end") chain._end = cb; return chain; };
    chain.save = (out) => { const wav = Buffer.alloc(160000); for (let i = 44; i + 1 < wav.length; i += 2) wav.writeInt16LE(4000, i); fs.writeFileSync(out, wav); chain._end && chain._end(); };
    return chain;
  };
  const svc = createAudioService({ axios, ffmpeg, workDir, sanitizeYemotText: (t) => t, safeErrorMeta: () => ({}) });
  const first = await svc.generateAndUploadGoogleTts("שלום מה שלומך", "tok", "fileA", "1", "he");
  const second = await svc.generateAndUploadGoogleTts("שלום מה שלומך", "tok", "fileB", "1", "he");
  assert.equal(first.cached, false);
  assert.equal(second.cached, true);
  assert.equal(second.fileBaseName, "fileA");
  assert.equal(gets, 1); assert.equal(posts, 1);
  fs.rmSync(workDir, { recursive: true, force: true });
});
