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
    assert.match(res.body, /^read=t-.+=path_3,,record,/);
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
