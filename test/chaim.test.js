"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createChaimHandler, sanitizeYemotText, isHangupPhrase } = require("../src/routes/chaim");

function mockRes() {
  return {
    headers: {},
    body: null,
    set(name, value) { this.headers[name] = value; },
    send(body) { this.body = body; return this; }
  };
}

function handlerWith(overrides = {}) {
  return createChaimHandler({
    env: { YM_API_TOKEN: "test-token" },
    axios: {
      get: async () => ({ data: Buffer.from("fake-wav") }),
      post: async () => { throw new Error("not used"); }
    },
    transcribe: async () => "שלום חיים מה שלומך",
    respond: async (history, text) => "שלום גם לך שמעתי שאמרת " + text,
    ...overrides
  });
}

const baseReq = (extra = {}) => ({
  query: { ApiPhone: "0501234567", ApiCallId: "call-1", ...extra },
  body: {}
});

test("greeting on first entry asks Yemot to record", async () => {
  const res = mockRes();
  await handlerWith()(baseReq(), res);
  assert.match(res.body, /^read=t-שלום אני חיים/);
  assert.match(res.body, /=path,,record,\/Transcription,,no$/);
});

test("second entry in same call does not greet again", async () => {
  const handler = handlerWith();
  await handler(baseReq(), mockRes());
  const res = mockRes();
  await handler(baseReq(), res);
  assert.equal(res.body, "read=t-=path,,record,/Transcription,,no");
});

test("spoken turn is answered and returns to extension 6", async () => {
  const handler = handlerWith();
  await handler(baseReq(), mockRes());
  const res = mockRes();
  await handler(baseReq({ path: "/Transcription/abc.wav" }), res);
  assert.match(res.body, /^id_list_message=t-שלום גם לך/);
  assert.match(res.body, /&go_to_folder=\/6$/);
  assert.ok(!/[.\-]/.test(res.body.split("t-")[1].split("&")[0]), "spoken text has no dot or hyphen");
});

test("hangup phrase ends the call", async () => {
  const handler = handlerWith({ transcribe: async () => "להתראות" });
  const res = mockRes();
  await handler(baseReq({ path: "/Transcription/abc.wav" }), res);
  assert.match(res.body, /&go_to_folder=hangup$/);
});

test("malformed recording path keeps the call alive", async () => {
  const res = mockRes();
  await handlerWith()(baseReq({ path: "/etc/passwd" }), res);
  assert.match(res.body, /^read=t-/);
});

test("model failure falls back to a spoken retry prompt", async () => {
  const handler = handlerWith({ respond: async () => { throw new Error("down"); } });
  const res = mockRes();
  await handler(baseReq({ path: "/Transcription/abc.wav" }), res);
  assert.match(res.body, /^read=t-סליחה/);
});

test("allowlist blocks other callers when configured", async () => {
  const handler = handlerWith({ env: { YM_API_TOKEN: "t", CHAIM_ALLOWED_PHONES: "0529999999" } });
  const res = mockRes();
  await handler(baseReq(), res);
  assert.match(res.body, /go_to_folder=hangup$/);
});

test("sanitize removes Yemot-breaking characters", () => {
  assert.equal(sanitizeYemotText("שלום, עולם. מה-שלומך?"), "שלום עולם מה שלומך");
  assert.equal(isHangupPhrase("להתראות"), true);
  assert.equal(isHangupPhrase("אני לא רוצה להתראות עכשיו כי יש לי שאלה ארוכה"), false);
});
