"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createAudioService } = require("../src/services/media");
const { sanitizeYemotText } = require("../src/utils/yemot-text");

function fakeRes() {
  return {
    body: null,
    set() {},
    send(body) { this.body = body; return this; }
  };
}
const svc = createAudioService({
  axios: {}, ffmpeg: () => {}, workDir: "/tmp",
  sanitizeYemotText, safeErrorMeta: () => ({})
});

test("recording parameter rotates per round", () => {
  const res = fakeRes();
  svc.sendYemotReadResponse(res, "", "path_3");
  assert.match(res.body, /=path_3,,record,/);
});

test("recording prompt is never an empty t-", () => {
  for (const text of ["", "   ", null, undefined]) {
    const res = fakeRes();
    svc.sendYemotReadResponse(res, text, "path_3");
    assert.match(res.body, /^read=f-\/1\/pbeep=path_3,,record,/);
    assert.ok(!res.body.startsWith("read=t-="), res.body);
  }
});

test("invalid recording parameter falls back to path", () => {
  const res = fakeRes();
  svc.sendYemotReadResponse(res, "שלום", "evil;rm");
  assert.match(res.body, /=path,,record,/);
});

test("spoken answer is never empty", () => {
  for (const text of ["", "   ", "...", null, undefined]) {
    const res = fakeRes();
    svc.sendYemotTtsResponse(res, text, "1");
    assert.match(res.body, /^id_list_message=t-.+&go_to_folder=\/1$/);
    assert.ok(!res.body.includes("t-&"), res.body);
  }
});

test("silent or too-short TTS wav is rejected so text is resent / falls back to spoken t-", () => {
  const silent = Buffer.alloc(4686); // 0.29s of near-silence, the live failure
  assert.equal(svc.isUsableTtsWav(silent, 200), false);
  const longSilent = Buffer.alloc(160000);
  assert.equal(svc.isUsableTtsWav(longSilent, 200), false);
  const speech = Buffer.alloc(160000);
  for (let i = 44; i + 1 < speech.length; i += 2) speech.writeInt16LE(4000, i);
  assert.equal(svc.isUsableTtsWav(speech, 200), true);
});
