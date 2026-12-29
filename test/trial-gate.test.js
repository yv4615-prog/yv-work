"use strict";

// Unified trial gate: one shared 10-minute trial across extensions
// 1-5, GET /trial/check + GET /trial/gate (Yemot format) + the Yemot
// keva billing hook POST /billing/yemot.

const test = require("node:test");
const assert = require("node:assert/strict");
const { createTrialStore } = require("../src/services/trial-store");
const { createTrialGateHandler } = require("../src/routes/trial-gate");
const { getTrialConfig, endMessage } = require("../src/utils/trial");
const { sanitizeYemotText } = require("../src/utils/yemot-text");
const { normalizePhone } = require("../src/utils/security");

const TEST_PHONE = "0500000001";
const OTHER_PHONE = "0500000002";

function fakeSupabase() {
  const trials = new Map(); // phone -> record (camelCase, as saved)
  const subs = new Map(); // phone -> subscriber row
  return {
    trials,
    subs,
    async getTrialUsage(phone) {
      return trials.get(phone) || null;
    },
    async saveTrialUsage(phone, record) {
      trials.set(phone, { ...record });
      return true;
    },
    async getSubscriber(phone) {
      return subs.get(phone) || null;
    },
    async addSubscriber(phone, { notes = "", source = "", paymentStatus = "manual" } = {}) {
      const now = new Date();
      const row = {
        phone, status: "active",
        addedAt: now.toISOString(), startsAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + 30 * 86400000).toISOString(),
        paymentStatus, lastPaymentAt: null, lastPaymentFailureAt: null,
        updatedAt: now.toISOString(), notes, source,
        active: true, expiredReason: null
      };
      subs.set(phone, row);
      // Mirror the real store: adding a subscriber sets the trial flag.
      const t = trials.get(phone) || { usedSeconds: 0, welcomed: false, warned: false, subscribed: false };
      trials.set(phone, { ...t, subscribed: true });
      return row;
    },
    async recordPaymentSuccess(phone, { source = "billing-webhook" } = {}) {
      const row = subs.get(phone);
      if (!row) return null;
      const base = new Date(row.expiresAt).getTime() > Date.now()
        ? new Date(row.expiresAt).getTime()
        : Date.now();
      const next = { ...row, status: "active", paymentStatus: "paid",
        lastPaymentAt: new Date().toISOString(), lastPaymentFailureAt: null,
        expiresAt: new Date(base + 30 * 86400000).toISOString(),
        updatedAt: new Date().toISOString(), source, active: true, expiredReason: null };
      subs.set(phone, next);
      return next;
    },
    async appendSubscriberNote(phone, tag) {
      const row = subs.get(phone);
      if (!row) return null;
      if (String(row.notes || "").includes(tag)) return row;
      const next = { ...row, notes: String(row.notes ? `${row.notes} ${tag}` : tag) };
      subs.set(phone, next);
      return next;
    }
  };
}

function failingSupabase() {
  return {
    async getTrialUsage() { throw new Error("db down"); },
    async saveTrialUsage() { throw new Error("db down"); },
    async getSubscriber() { throw new Error("db down"); }
  };
}

function fakeRes() {
  return {
    statusCode: 200, headers: {}, body: null,
    set(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    type(value) { this.headers["Content-Type"] = value; return this; },
    send(body) { this.body = body; return this; },
    json(value) { this.body = JSON.stringify(value); return this; }
  };
}

function makeGate(supabase) {
  const store = createTrialStore({ supabase, safeErrorMeta: () => ({}) });
  const handler = createTrialGateHandler({
    trialStore: store, supabase,
    isAuthorized: (req) => req._auth === true,
    normalizePhone, sanitizeYemotText
  });
  return { store, handler };
}

function authedReq(query = {}, body = {}) {
  return { _auth: true, query, body };
}

// ---- Shared checkTrial ----

test("checkTrial: fresh caller allowed with full 10 minutes", async () => {
  const { store } = makeGate(fakeSupabase());
  const r = await store.checkTrial(TEST_PHONE, { elapsedSeconds: 0 });
  assert.equal(r.allowed, true);
  assert.equal(r.remainingSeconds, 600);
  assert.equal(r.usedSeconds, 0);
});

test("checkTrial: minutes accumulate across extensions (Roni -> news)", async () => {
  const { store } = makeGate(fakeSupabase());
  let r = await store.checkTrial(TEST_PHONE, { elapsedSeconds: 240, ext: "1" });
  assert.equal(r.allowed, true);
  assert.equal(r.usedSeconds, 240);
  r = await store.checkTrial(TEST_PHONE, { elapsedSeconds: 240, ext: "2" });
  assert.equal(r.allowed, true);
  assert.equal(r.usedSeconds, 480);
  r = await store.checkTrial(TEST_PHONE, { elapsedSeconds: 120, ext: "2" });
  assert.equal(r.allowed, false);
  assert.equal(r.usedSeconds, 600);
  assert.equal(r.remainingSeconds, 0);
});

test("checkTrial: trial — songs/podcasts/info locked, no time consumed", async () => {
  const { store } = makeGate(fakeSupabase());
  // Fresh trial caller entering songs: locked, 0 seconds used.
  let r = await store.checkTrial(TEST_PHONE, { elapsedSeconds: 120, ext: "3" });
  assert.equal(r.allowed, false);
  assert.equal(r.locked, true);
  assert.equal(r.usedSeconds, 0);
  assert.equal(r.remainingSeconds, 600);
  // Same for podcasts, even with a turn delta attached.
  r = await store.checkTrial(TEST_PHONE, { elapsedSeconds: 240, ext: "4" });
  assert.equal(r.allowed, false);
  assert.equal(r.locked, true);
  assert.equal(r.usedSeconds, 0);
  // Same for info.
  r = await store.checkTrial(TEST_PHONE, { elapsedSeconds: 240, ext: "5" });
  assert.equal(r.allowed, false);
  assert.equal(r.locked, true);
  assert.equal(r.usedSeconds, 0);
  // The trial is still whole afterwards: Roni and news stay open.
  r = await store.checkTrial(TEST_PHONE, { elapsedSeconds: 60, ext: "1" });
  assert.equal(r.allowed, true);
  assert.equal(r.locked, false);
  assert.equal(r.usedSeconds, 60);
  r = await store.checkTrial(TEST_PHONE, { elapsedSeconds: 0, ext: "2" });
  assert.equal(r.allowed, true);
  assert.equal(r.locked, false);
});

test("checkTrial: subscriber and exempt callers are never locked out", async () => {
  const supabase = fakeSupabase();
  const { store } = makeGate(supabase);
  await supabase.addSubscriber(TEST_PHONE, { paymentStatus: "paid" });
  for (const ext of ["3", "4", "5"]) {
    const r = await store.checkTrial(TEST_PHONE, { elapsedSeconds: 0, ext });
    assert.equal(r.allowed, true, `subscriber ext ${ext} open`);
    assert.equal(r.locked, false);
  }
  const config = getTrialConfig({ TRIAL_EXEMPT_PHONES: OTHER_PHONE });
  const r = await store.checkTrial(OTHER_PHONE, { elapsedSeconds: 600, ext: "3", config });
  assert.equal(r.allowed, true);
  assert.equal(r.exempt, true);
  assert.equal(r.locked, false);
});

test("checkTrial: exhaustion wins over locked (end message, not locked)", async () => {
  const { store } = makeGate(fakeSupabase());
  await store.checkTrial(TEST_PHONE, { elapsedSeconds: 240, ext: "1" });
  await store.checkTrial(TEST_PHONE, { elapsedSeconds: 240, ext: "2" });
  await store.checkTrial(TEST_PHONE, { elapsedSeconds: 120, ext: "1" });
  const r = await store.checkTrial(TEST_PHONE, { elapsedSeconds: 0, ext: "3" });
  assert.equal(r.allowed, false);
  assert.equal(r.locked, false);
  assert.equal(r.usedSeconds, 600);
  assert.equal(r.remainingSeconds, 0);
});

test("checkTrial: subscriber is allowed even with an exhausted trial", async () => {
  const supabase = fakeSupabase();
  const { store } = makeGate(supabase);
  await supabase.addSubscriber(TEST_PHONE, { paymentStatus: "paid" });
  const r = await store.checkTrial(TEST_PHONE, { elapsedSeconds: 0 });
  assert.equal(r.allowed, true);
  assert.equal(r.subscribed, true);
});

test("checkTrial: exempt phone is allowed and not counted", async () => {
  const supabase = fakeSupabase();
  const store = createTrialStore({ supabase, safeErrorMeta: () => ({}) });
  const config = getTrialConfig({ TRIAL_EXEMPT_PHONES: TEST_PHONE });
  const r = await store.checkTrial(TEST_PHONE, { elapsedSeconds: 600, config });
  assert.equal(r.allowed, true);
  assert.equal(r.exempt, true);
  assert.equal(supabase.trials.has(TEST_PHONE), false);
});

test("checkTrial: turn delta is capped at 240s", async () => {
  const { store } = makeGate(fakeSupabase());
  const r = await store.checkTrial(TEST_PHONE, { elapsedSeconds: 9999 });
  assert.equal(r.usedSeconds, 240);
  assert.equal(r.allowed, true);
});

test("checkTrial: fail-open when the store throws", async () => {
  const { store } = makeGate(failingSupabase());
  const r = await store.checkTrial(TEST_PHONE, { elapsedSeconds: 0 });
  assert.equal(r.allowed, true);
  assert.equal(r.failOpen, true);
});

// ---- Playfile sessions (lazy close, per-session cap) ----

test("playfile session: entry opens a session, next check closes it lazily", async () => {
  const { store } = makeGate(fakeSupabase());
  const config = getTrialConfig({});
  const start = Date.now();
  store.openPlayfileSession(TEST_PHONE, "2", start);
  assert.equal(store.hasPlayfileSession(TEST_PHONE), true);
  // 90 seconds later the caller checks from songs: the news session
  // closes and its 90s land in the same counter.
  const r = await store.checkTrial(TEST_PHONE, {
    elapsedSeconds: 0, nowMs: start + 90 * 1000
  });
  assert.equal(store.hasPlayfileSession(TEST_PHONE), false);
  assert.equal(r.usedSeconds, 90);
  assert.equal(r.allowed, true);
});

test("playfile session: one session is capped at 10 minutes", async () => {
  const { store } = makeGate(fakeSupabase());
  const start = Date.now();
  store.openPlayfileSession(TEST_PHONE, "4", start);
  const r = await store.checkTrial(TEST_PHONE, {
    elapsedSeconds: 0, nowMs: start + 60 * 60 * 1000
  });
  assert.equal(r.usedSeconds, 600);
  assert.equal(r.allowed, false);
});

// ---- GET /trial/check (JSON, secret) ----

test("trial/check: no secret -> 403; bad phone -> 400", async () => {
  const { handler } = makeGate(fakeSupabase());
  let res = fakeRes();
  await handler.checkHandler({ _auth: false, query: { phone: TEST_PHONE }, body: {} }, res);
  assert.equal(res.statusCode, 403);
  res = fakeRes();
  await handler.checkHandler(authedReq({ phone: "abc" }), res);
  assert.equal(res.statusCode, 400);
});

test("trial/check: 0 minutes left -> blocked in every extension (end wins over locked)", async () => {
  const supabase = fakeSupabase();
  const { store, handler } = makeGate(supabase);
  await store.checkTrial(TEST_PHONE, { elapsedSeconds: 240 });
  await store.checkTrial(TEST_PHONE, { elapsedSeconds: 240 });
  await store.checkTrial(TEST_PHONE, { elapsedSeconds: 120 });
  for (const ext of ["1", "2", "3", "4", "5"]) {
    const res = fakeRes();
    await handler.checkHandler(authedReq({ phone: TEST_PHONE, ext }), res);
    const body = JSON.parse(res.body);
    assert.equal(body.allowed, false, `ext ${ext} should be blocked`);
    assert.equal(body.locked, false, `ext ${ext} exhausted, not locked`);
    assert.equal(body.usedSeconds, 600);
  }
});

test("trial/check: trial caller is locked on songs/podcasts/info, open on Roni/news", async () => {
  const { handler } = makeGate(fakeSupabase());
  for (const ext of ["3", "4", "5"]) {
    const res = fakeRes();
    await handler.checkHandler(authedReq({ phone: TEST_PHONE, ext }), res);
    const body = JSON.parse(res.body);
    assert.equal(body.allowed, false, `ext ${ext} locked`);
    assert.equal(body.locked, true);
    assert.equal(body.usedSeconds, 0);
    assert.equal(body.remainingSeconds, 600);
  }
  for (const ext of ["1", "2"]) {
    const res = fakeRes();
    await handler.checkHandler(authedReq({ phone: TEST_PHONE, ext }), res);
    const body = JSON.parse(res.body);
    assert.equal(body.allowed, true, `ext ${ext} open in trial`);
    assert.equal(body.locked, false);
  }
});

test("trial/check: subscriber -> open in every extension", async () => {
  const supabase = fakeSupabase();
  const { store, handler } = makeGate(supabase);
  await store.checkTrial(TEST_PHONE, { elapsedSeconds: 240 });
  await store.checkTrial(TEST_PHONE, { elapsedSeconds: 240 });
  await store.checkTrial(TEST_PHONE, { elapsedSeconds: 120 });
  await supabase.addSubscriber(TEST_PHONE, { paymentStatus: "paid" });
  // Cache refreshes at most once a minute; force it for the test.
  store._cache.delete(TEST_PHONE);
  for (const ext of ["1", "2", "3", "4", "5"]) {
    const res = fakeRes();
    await handler.checkHandler(authedReq({ phone: TEST_PHONE, ext }), res);
    const body = JSON.parse(res.body);
    assert.equal(body.allowed, true, `ext ${ext} should be open`);
    assert.equal(body.subscribed, true);
  }
});

// ---- GET /trial/gate (Yemot format) ----

test("trial/gate: no secret -> 403; unknown ext -> hangup", async () => {
  const { handler } = makeGate(fakeSupabase());
  let res = fakeRes();
  await handler.gateHandler({ _auth: false, query: { ApiPhone: TEST_PHONE, SHL: "2" }, body: {} }, res);
  assert.equal(res.statusCode, 403);
  res = fakeRes();
  await handler.gateHandler(authedReq({ ApiPhone: TEST_PHONE, SHL: "7" }), res);
  assert.match(res.body, /go_to_folder=hangup/);
});

test("trial/gate: allowed caller goes to the moved menu and opens a session", async () => {
  const supabase = fakeSupabase();
  const { store, handler } = makeGate(supabase);
  // News (2) is open in the trial.
  let res = fakeRes();
  await handler.gateHandler(authedReq({ ApiPhone: OTHER_PHONE, SHL: "2" }), res);
  assert.equal(res.body, "go_to_folder=/2/0/1/1");
  assert.equal(store.hasPlayfileSession(OTHER_PHONE), true);
  // Info (5) is subscriber-only in the trial: a subscriber reaches /5/0.
  await supabase.addSubscriber(TEST_PHONE, { paymentStatus: "paid" });
  res = fakeRes();
  await handler.gateHandler(authedReq({ ApiPhone: TEST_PHONE, SHL: "5" }), res);
  assert.equal(res.body, "go_to_folder=/5/0");
});

test("trial/gate: trial caller entering info hears the locked message, no session", async () => {
  const { store, handler } = makeGate(fakeSupabase());
  const res = fakeRes();
  await handler.gateHandler(authedReq({ ApiPhone: TEST_PHONE, SHL: "5" }), res);
  assert.match(res.body, /^read=t-/);
  assert.match(res.body, /gateKey1,,1,1,20,No,no,no,,2\.0,,Ok,end$/);
  assert.match(res.body, /המידע פתוח למנויים בלבד/);
  assert.match(res.body, /18 שקלים לחודש/);
  assert.match(res.body, /לחזרה לתפריט הראשי הקישו 0/);
  assert.doesNotMatch(res.body, /יום הטעימה/);
  assert.doesNotMatch(res.body, /הקישו 1/);
  assert.equal(store.hasPlayfileSession(TEST_PHONE), false);
  // No trial time was consumed by the locked entry.
  const r = await store.checkTrial(TEST_PHONE, { elapsedSeconds: 0, ext: "1" });
  assert.equal(r.usedSeconds, 0);
  assert.equal(r.allowed, true);
});

test("trial/gate: trial caller entering podcasts hears the locked message, no session", async () => {
  const { store, handler } = makeGate(fakeSupabase());
  const res = fakeRes();
  await handler.gateHandler(authedReq({ ApiPhone: TEST_PHONE, SHL: "4" }), res);
  assert.match(res.body, /^read=t-/);
  assert.match(res.body, /gateKey1,,1,1,20,No,no,no,,2\.0,,Ok,end$/);
  assert.match(res.body, /הפודקאסטים פתוחים למנויים בלבד/);
  assert.match(res.body, /18 שקלים לחודש/);
  assert.match(res.body, /לחזרה לתפריט הראשי הקישו 0/);
  assert.doesNotMatch(res.body, /יום הטעימה/);
  assert.doesNotMatch(res.body, /הקישו 1/);
  assert.equal(store.hasPlayfileSession(TEST_PHONE), false);
  // No trial time was consumed by the locked entry.
  const r = await store.checkTrial(TEST_PHONE, { elapsedSeconds: 0, ext: "1" });
  assert.equal(r.usedSeconds, 0);
  assert.equal(r.allowed, true);
});

test("trial/gate: locked keys — 2 repeats the locked message, 0 goes to the main menu, 1 hangs up", async () => {
  const { handler } = makeGate(fakeSupabase());
  let res = fakeRes();
  await handler.gateHandler(authedReq({ ApiPhone: TEST_PHONE, SHL: "4" }), res);
  assert.match(res.body, /gateKey1,,1,1,20,No,no,no,,2\.0,,Ok,end$/);
  res = fakeRes();
  await handler.gateHandler(authedReq({ ApiPhone: TEST_PHONE, SHL: "4", gateKey1: "2" }), res);
  assert.match(res.body, /gateKey2,,1,1,20,No,no,no,,2\.0,,Ok,end$/);
  assert.match(res.body, /הפודקאסטים פתוחים למנויים בלבד/);
  res = fakeRes();
  await handler.gateHandler(authedReq({ ApiPhone: TEST_PHONE, SHL: "4", gateKey1: "0" }), res);
  assert.equal(res.body, "go_to_folder=/");
  res = fakeRes();
  await handler.gateHandler(authedReq({ ApiPhone: TEST_PHONE, SHL: "4", gateKey1: "1" }), res);
  assert.match(res.body, /go_to_folder=hangup/);
  assert.match(res.body, /תודה שהתנסית/);
});

test("trial/gate: subscriber entering podcasts goes to the menu, never the locked message", async () => {
  const supabase = fakeSupabase();
  const { handler } = makeGate(supabase);
  await supabase.addSubscriber(TEST_PHONE, { paymentStatus: "paid" });
  const res = fakeRes();
  await handler.gateHandler(authedReq({ ApiPhone: TEST_PHONE, SHL: "4" }), res);
  assert.equal(res.body, "go_to_folder=/4/0");
});

test("trial/gate: blocked caller hears the end message with keys 2/0", async () => {
  const { store, handler } = makeGate(fakeSupabase());
  await store.checkTrial(TEST_PHONE, { elapsedSeconds: 240 });
  await store.checkTrial(TEST_PHONE, { elapsedSeconds: 240 });
  await store.checkTrial(TEST_PHONE, { elapsedSeconds: 240 });
  const res = fakeRes();
  await handler.gateHandler(authedReq({ ApiPhone: TEST_PHONE, SHL: "2" }), res);
  assert.match(res.body, /^read=t-/);
  assert.match(res.body, /gateKey1,,1,1,20,No,no,no,,2\.0,,Ok,end$/);
  assert.match(res.body, /יום הטעימה/);
});

test("trial/gate: key 1 hangs up (no payment key), key 2 repeats, key 0 hangs up", async () => {
  const { store, handler } = makeGate(fakeSupabase());
  await store.checkTrial(TEST_PHONE, { elapsedSeconds: 240 });
  await store.checkTrial(TEST_PHONE, { elapsedSeconds: 240 });
  await store.checkTrial(TEST_PHONE, { elapsedSeconds: 240 });
  let res = fakeRes();
  await handler.gateHandler(authedReq({ ApiPhone: TEST_PHONE, SHL: "2", gateKey1: "1" }), res);
  assert.match(res.body, /go_to_folder=hangup/);
  assert.match(res.body, /תודה שהתנסית/);
  assert.doesNotMatch(res.body, /5\/9/);
  res = fakeRes();
  await handler.gateHandler(authedReq({ ApiPhone: TEST_PHONE, SHL: "2", gateKey1: "2" }), res);
  assert.match(res.body, /gateKey1,,1,1,20,No,no,no,,2\.0,,Ok,end$/);
  assert.match(res.body, /המנוי הוא 18 שקלים לחודש/);
  res = fakeRes();
  await handler.gateHandler(authedReq({ ApiPhone: TEST_PHONE, SHL: "2", gateKey1: "0" }), res);
  assert.match(res.body, /go_to_folder=hangup/);
  assert.match(res.body, /תודה שהתנסית/);
});

test("trial/check: removed subscriber (row gone out-of-band) reports reason 'removed'", async () => {
  const supabase = fakeSupabase();
  const { store, handler } = makeGate(supabase);
  await supabase.addSubscriber(TEST_PHONE, { paymentStatus: "paid" });
  // Subscriber row deleted out-of-band (e.g. direct DB delete): the
  // trial record's `subscribed` flag is stale, the row is gone.
  supabase.subs.delete(TEST_PHONE);
  store._cache.delete(TEST_PHONE);
  // Exhaust the fallback trial too, so the caller is blocked.
  await store.checkTrial(TEST_PHONE, { elapsedSeconds: 240 });
  await store.checkTrial(TEST_PHONE, { elapsedSeconds: 240 });
  await store.checkTrial(TEST_PHONE, { elapsedSeconds: 120 });
  const res = fakeRes();
  await handler.checkHandler(authedReq({ phone: TEST_PHONE, ext: "3" }), res);
  const body = JSON.parse(res.body);
  assert.equal(body.allowed, false);
  assert.equal(body.subscribed, false);
  assert.equal(body.subscriberExpiredReason, "removed");
});

test("trial/gate: removed subscriber with an exhausted trial hears the removed end message", async () => {
  const supabase = fakeSupabase();
  const { store, handler } = makeGate(supabase);
  await supabase.addSubscriber(TEST_PHONE, { paymentStatus: "paid" });
  supabase.subs.delete(TEST_PHONE);
  store._cache.delete(TEST_PHONE);
  await exhaustTrial(store);
  const res = fakeRes();
  await handler.gateHandler(authedReq({ ApiPhone: TEST_PHONE, SHL: "2" }), res);
  assert.match(res.body, /המנוי הוסר/);
  assert.match(res.body, /לחידוש|לחדש את המנוי/);
});

test("trial/gate: lapsed subscriber with an exhausted trial hears the expired end message", async () => {
  const supabase = fakeSupabase();
  const { store, handler } = makeGate(supabase);
  // Subscriber whose month ended: add, then move expiry to the past.
  await supabase.addSubscriber(TEST_PHONE, { paymentStatus: "paid" });
  const row = supabase.subs.get(TEST_PHONE);
  row.expiresAt = new Date(Date.now() - 1000).toISOString();
  row.active = false;
  row.expiredReason = "expired";
  store._cache.delete(TEST_PHONE);
  // The lapsed subscriber falls back to the trial; exhaust that too.
  await store.checkTrial(TEST_PHONE, { elapsedSeconds: 240 });
  await store.checkTrial(TEST_PHONE, { elapsedSeconds: 240 });
  await store.checkTrial(TEST_PHONE, { elapsedSeconds: 120 });
  const res = fakeRes();
  await handler.gateHandler(authedReq({ ApiPhone: TEST_PHONE, SHL: "4" }), res);
  assert.match(res.body, /תקופת המנוי הסתיימה/);
  assert.match(res.body, /לחידוש|לחדש את המנוי/);
});

// ---- POST /billing/yemot ----

test("billing/yemot: no secret -> 403; missing approval -> 400", async () => {
  const { handler } = makeGate(fakeSupabase());
  let res = fakeRes();
  await handler.billingYemotHandler({ _auth: false, body: { phone: TEST_PHONE, approval: "123" } }, res);
  assert.equal(res.statusCode, 403);
  res = fakeRes();
  await handler.billingYemotHandler({ _auth: true, body: { phone: TEST_PHONE } }, res);
  assert.equal(res.statusCode, 400);
});

test("billing/yemot: new keva success adds a paid subscriber; repeat approval is a no-op", async () => {
  const supabase = fakeSupabase();
  const { handler } = makeGate(supabase);
  let res = fakeRes();
  await handler.billingYemotHandler(
    { _auth: true, body: { phone: TEST_PHONE, approval: "987654" } }, res);
  let body = JSON.parse(res.body);
  assert.equal(body.ok, true);
  assert.equal(body.alreadyProcessed, false);
  assert.equal(body.subscriber.paymentStatus, "paid");
  assert.equal(body.subscriber.source, "yemot-keva");
  const firstExpiry = body.subscriber.expiresAt;
  // Same approval delivered again (poller retry): no second month.
  res = fakeRes();
  await handler.billingYemotHandler(
    { _auth: true, body: { phone: TEST_PHONE, approval: "987654" } }, res);
  body = JSON.parse(res.body);
  assert.equal(body.alreadyProcessed, true);
  assert.equal(body.subscriber.expiresAt, firstExpiry);
  // A new approval (next month's charge) extends the month.
  res = fakeRes();
  await handler.billingYemotHandler(
    { _auth: true, body: { phone: TEST_PHONE, approval: "987655" } }, res);
  body = JSON.parse(res.body);
  assert.equal(body.alreadyProcessed, false);
  assert.ok(new Date(body.subscriber.expiresAt).getTime() > new Date(firstExpiry).getTime());
});

test("trial messages are system-wide, not Roni-only", () => {
  const config = getTrialConfig({});
  assert.match(endMessage(config), /התנסית במערכת/);
  assert.doesNotMatch(endMessage(config), /רוני/);
});

// ---- GET /trial/gate with SHL=root (root gate: payment before menu) ----
// The root folder becomes an api extension pointing here. Allowed
// callers hear the root menu itself (f-M1000 read, digit routing);
// blocked callers hear the payment keypad before any menu. The gate
// must NEVER answer go_to_folder=/ at root: root IS the api
// extension, so that would re-enter the gate forever.

async function exhaustTrial(store, phone = TEST_PHONE) {
  await store.checkTrial(phone, { elapsedSeconds: 240 });
  await store.checkTrial(phone, { elapsedSeconds: 240 });
  await store.checkTrial(phone, { elapsedSeconds: 240 });
}

test("trial/gate root: fresh caller hears the menu read, never go_to_folder=/", async () => {
  const { handler } = makeGate(fakeSupabase());
  const res = fakeRes();
  await handler.gateHandler(authedReq({ ApiPhone: OTHER_PHONE, SHL: "root" }), res);
  assert.match(res.body, /^read=f-M1000=rootKey1,,1,1,10,No,no,no,,0\.1\.2\.3\.4\.5\.6\.7\.8\.9\.\*\.\#,,Ok,end$/);
  assert.doesNotMatch(res.body, /go_to_folder=\//);
});

test("trial/gate root: menu digits route to /0-/9 like the native menu (6/7/8 under 9)", async () => {
  const { handler } = makeGate(fakeSupabase());
  const expected = {
    0: "/0", 1: "/1", 2: "/2", 3: "/3", 4: "/4",
    5: "/5", 6: "/9/1", 7: "/9/2", 8: "/9/3", 9: "/9"
  };
  for (const digit of ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"]) {
    const res = fakeRes();
    await handler.gateHandler(authedReq({ ApiPhone: OTHER_PHONE, SHL: "root", rootKey1: digit }), res);
    assert.equal(res.body, `go_to_folder=${expected[digit]}`, `digit ${digit}`);
  }
});

test("trial/gate root: * and # replay the menu instead of leaving root", async () => {
  const { handler } = makeGate(fakeSupabase());
  for (const key of ["*", "#"]) {
    const res = fakeRes();
    await handler.gateHandler(authedReq({ ApiPhone: OTHER_PHONE, SHL: "root", rootKey1: key }), res);
    assert.match(res.body, /^read=f-M1000=rootKey\d+,/);
  }
});

test("trial/gate root: menu timeout replays once, then hangs up with goodbye", async () => {
  const { handler } = makeGate(fakeSupabase());
  let res = fakeRes();
  await handler.gateHandler(authedReq({ ApiPhone: OTHER_PHONE, SHL: "root" }), res);
  assert.match(res.body, /^read=f-M1000=rootKey1,/);
  res = fakeRes();
  await handler.gateHandler(authedReq({ ApiPhone: OTHER_PHONE, SHL: "root", rootKey1: "end" }), res);
  assert.match(res.body, /^read=f-M1000=rootKey2,/);
  res = fakeRes();
  await handler.gateHandler(authedReq({ ApiPhone: OTHER_PHONE, SHL: "root", rootKey2: "end" }), res);
  assert.match(res.body, /go_to_folder=hangup/);
  assert.match(res.body, /תודה שהתנסית/);
});

test("trial/gate root: expired caller hears the tasting-day keypad before any menu", async () => {
  const { store, handler } = makeGate(fakeSupabase());
  await exhaustTrial(store);
  const res = fakeRes();
  await handler.gateHandler(authedReq({ ApiPhone: TEST_PHONE, SHL: "root" }), res);
  assert.match(res.body, /^read=t-/);
  assert.match(res.body, /יום הטעימה/);
  assert.match(res.body, /gateKey1,,1,1,20,No,no,no,,2\.0\.7\.8,,Ok,end$/);
  assert.doesNotMatch(res.body, /M1000/);
  assert.doesNotMatch(res.body, /go_to_folder=\//);
});

test("trial/gate root: blocked keys 1=hangup, 2=repeat, 7=voicemail, 8=answers, 0=hangup", async () => {
  const { store, handler } = makeGate(fakeSupabase());
  await exhaustTrial(store);
  let res = fakeRes();
  await handler.gateHandler(authedReq({ ApiPhone: TEST_PHONE, SHL: "root" }), res);
  assert.match(res.body, /gateKey1,,1,1,20,No,no,no,,2\.0\.7\.8,,Ok,end$/);
  res = fakeRes();
  await handler.gateHandler(authedReq({ ApiPhone: TEST_PHONE, SHL: "root", gateKey1: "1" }), res);
  assert.match(res.body, /go_to_folder=hangup/);
  assert.match(res.body, /תודה שהתנסית/);
  assert.doesNotMatch(res.body, /5\/9/);
  res = fakeRes();
  await handler.gateHandler(authedReq({ ApiPhone: TEST_PHONE, SHL: "root", gateKey1: "2" }), res);
  assert.match(res.body, /gateKey2,,1,1,20,No,no,no,,2\.0\.7\.8,,Ok,end$/);
  assert.match(res.body, /המנוי הוא 18 שקלים לחודש/);
  res = fakeRes();
  await handler.gateHandler(authedReq({ ApiPhone: TEST_PHONE, SHL: "root", gateKey2: "7" }), res);
  assert.equal(res.body, "go_to_folder=/9/2");
  res = fakeRes();
  await handler.gateHandler(authedReq({ ApiPhone: TEST_PHONE, SHL: "root", gateKey1: "8" }), res);
  assert.equal(res.body, "go_to_folder=/9/3");
  res = fakeRes();
  await handler.gateHandler(authedReq({ ApiPhone: TEST_PHONE, SHL: "root", gateKey1: "0" }), res);
  assert.match(res.body, /go_to_folder=hangup/);
  assert.match(res.body, /תודה שהתנסית/);
});

test("trial/gate root: subscriber passes to the menu even with an exhausted trial", async () => {
  const supabase = fakeSupabase();
  const { store, handler } = makeGate(supabase);
  await exhaustTrial(store);
  await supabase.addSubscriber(TEST_PHONE, { paymentStatus: "paid" });
  store._cache.delete(TEST_PHONE);
  const res = fakeRes();
  await handler.gateHandler(authedReq({ ApiPhone: TEST_PHONE, SHL: "root" }), res);
  assert.match(res.body, /^read=f-M1000=rootKey1,/);
});

test("trial/gate root: exempt phone passes to the menu", async () => {
  const previous = process.env.TRIAL_EXEMPT_PHONES;
  process.env.TRIAL_EXEMPT_PHONES = TEST_PHONE;
  try {
    const { handler } = makeGate(fakeSupabase());
    const res = fakeRes();
    await handler.gateHandler(authedReq({ ApiPhone: TEST_PHONE, SHL: "root" }), res);
    assert.match(res.body, /^read=f-M1000=rootKey1,/);
  } finally {
    if (previous === undefined) delete process.env.TRIAL_EXEMPT_PHONES;
    else process.env.TRIAL_EXEMPT_PHONES = previous;
  }
});

test("trial/gate root: store failure fails open to the menu, never to hangup or /", async () => {
  const { handler } = makeGate(failingSupabase());
  const res = fakeRes();
  await handler.gateHandler(authedReq({ ApiPhone: TEST_PHONE, SHL: "root" }), res);
  assert.match(res.body, /^read=f-M1000=rootKey1,/);
  assert.doesNotMatch(res.body, /go_to_folder=\//);
});

test("trial/gate root: no phone fails open to the menu; extension gate still hangs up", async () => {
  const { handler } = makeGate(fakeSupabase());
  let res = fakeRes();
  await handler.gateHandler(authedReq({ SHL: "root" }), res);
  assert.match(res.body, /^read=f-M1000=rootKey1,/);
  res = fakeRes();
  await handler.gateHandler(authedReq({ SHL: "2" }), res);
  assert.match(res.body, /go_to_folder=hangup/);
  assert.match(res.body, /לא זיהיתי מספר טלפון/);
});

test("trial/gate root: lapsed subscriber with an exhausted trial hears the expired end message", async () => {
  const supabase = fakeSupabase();
  const { store, handler } = makeGate(supabase);
  await supabase.addSubscriber(TEST_PHONE, { paymentStatus: "paid" });
  const row = supabase.subs.get(TEST_PHONE);
  row.expiresAt = new Date(Date.now() - 1000).toISOString();
  row.active = false;
  row.expiredReason = "expired";
  store._cache.delete(TEST_PHONE);
  await exhaustTrial(store);
  const res = fakeRes();
  await handler.gateHandler(authedReq({ ApiPhone: TEST_PHONE, SHL: "root" }), res);
  assert.match(res.body, /תקופת המנוי הסתיימה/);
  assert.match(res.body, /gateKey1,,1,1,20,No,no,no,,2\.0\.7\.8,,Ok,end$/);
});
