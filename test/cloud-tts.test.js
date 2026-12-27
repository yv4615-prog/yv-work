"use strict";
// Cloud TTS layer: with no key, falls back to Translate (existing path).
// With a bad key, Cloud fails per chunk and Translate is used instead.
const assert = require("node:assert");
const { test } = require("node:test");
const { createAudioService } = require("../src/services/media");

function makeSvc(axiosMock) {
  return createAudioService({
    axios: axiosMock,
    ffmpeg: () => { throw new Error("ffmpeg not used in these tests"); },
    workDir: "/tmp",
    sanitizeYemotText: (t) => String(t || "").trim(),
    safeErrorMeta: (e) => ({ message: e?.message || String(e) })
  });
}

test("cloud TTS disabled without key: synthesize throws, Translate path is used", async () => {
  delete process.env.GOOGLE_TTS_API_KEY;
  const svc = makeSvc({ get: async () => ({ data: Buffer.alloc(0) }) });
  await assert.rejects(() => svc.synthesizeCloudTtsChunk("שלום"), /not set/);
});

test("cloud TTS with key: posts to texttospeech API and returns MP3 bytes", async () => {
  process.env.GOOGLE_TTS_API_KEY = "test-key";
  process.env.GOOGLE_TTS_VOICE = "he-IL-Wavenet-A";
  let postedUrl = "";
  let postedBody = null;
  const fakeMp3 = Buffer.alloc(2048, 1);
  const svc = makeSvc({
    post: async (url, body) => {
      postedUrl = url;
      postedBody = body;
      return { data: { audioContent: fakeMp3.toString("base64") } };
    }
  });
  const out = await svc.synthesizeCloudTtsChunk("שלום עולם");
  assert.equal(out.byteLength, 2048);
  assert.match(postedUrl, /texttospeech\.googleapis\.com\/v1\/text:synthesize/);
  assert.equal(postedBody.voice.name, "he-IL-Wavenet-A");
  assert.equal(postedBody.voice.languageCode, "he-IL");
  assert.equal(postedBody.audioConfig.audioEncoding, "MP3");
  delete process.env.GOOGLE_TTS_API_KEY;
  delete process.env.GOOGLE_TTS_VOICE;
});

test("cloud TTS empty audio throws so caller can fall back", async () => {
  process.env.GOOGLE_TTS_API_KEY = "test-key";
  const svc = makeSvc({
    post: async () => ({ data: { audioContent: Buffer.alloc(10).toString("base64") } })
  });
  await assert.rejects(() => svc.synthesizeCloudTtsChunk("שלום"), /empty audio/);
  delete process.env.GOOGLE_TTS_API_KEY;
});
