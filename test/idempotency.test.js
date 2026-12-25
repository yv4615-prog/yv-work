const test = require("node:test");
const assert = require("node:assert/strict");
const { createIdempotencyGuard } = require("../src/utils/runtime");

test("idempotency claims are scoped to caller and call identifier", () => {
  const guard = createIdempotencyGuard({ ttlMs: 5000, maxEntries: 10, now: () => 1000 });
  assert.equal(guard.claim("0501234567", "call-1"), true);
  assert.equal(guard.claim("0501234567", "call-1"), false);
  assert.equal(guard.claim("0507654321", "call-1"), true);
  assert.equal(guard.size, 2);
});

test("a new recording in the same call is not treated as a duplicate", () => {
  const guard = createIdempotencyGuard({ ttlMs: 5000, maxEntries: 10, now: () => 1000 });
  const callId = "call-1";
  assert.equal(guard.claim("0501234567", `${callId}:ivr2:/Transcription/recording-1.wav`), true);
  assert.equal(guard.claim("0501234567", `${callId}:ivr2:/Transcription/recording-1.wav`), false);
  assert.equal(guard.claim("0501234567", `${callId}:ivr2:/Transcription/recording-2.wav`), true);
});

test("expired claims can be processed again", () => {
  let now = 1000;
  const guard = createIdempotencyGuard({ ttlMs: 2000, maxEntries: 10, now: () => now });
  assert.equal(guard.claim("0501234567", "call-2"), true);
  now = 2999;
  assert.equal(guard.claim("0501234567", "call-2"), false);
  now = 3000;
  assert.equal(guard.claim("0501234567", "call-2"), true);
});

test("idempotency guard fails closed when its bounded store is full", () => {
  const guard = createIdempotencyGuard({ ttlMs: 5000, maxEntries: 1, now: () => 1000 });
  assert.equal(guard.claim("0501234567", "call-1"), true);
  assert.equal(guard.claim("0501234567", "call-2"), false);
  assert.equal(guard.size, 1);
});

test("invalid scope and identifiers are rejected", () => {
  const guard = createIdempotencyGuard();
  assert.equal(guard.claim("", "call"), false);
  assert.equal(guard.claim("phone", ""), false);
  assert.equal(guard.claim(null, null), false);
});

test("a released claim can be processed again (failed attempt must not loop)", () => {
  const guard = createIdempotencyGuard({ ttlMs: 5000, maxEntries: 10, now: () => 1000 });
  assert.equal(guard.claim("0501234567", "call-1:/Transcription/a.wav"), true);
  assert.equal(guard.claim("0501234567", "call-1:/Transcription/a.wav"), false);
  assert.equal(guard.release("0501234567", "call-1:/Transcription/a.wav"), true);
  assert.equal(guard.claim("0501234567", "call-1:/Transcription/a.wav"), true);
});
