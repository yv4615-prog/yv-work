"use strict";

// Phone DTMF subscriber menu (extension 9/3/4): drives the handler the
// way Yemot does, one request per read, with all previous read values
// accumulated in the params (like trialKeyN / path_N).

const test = require("node:test");
const assert = require("node:assert/strict");
const { createSubsAdminHandler } = require("../src/routes/subs-admin");
const { sanitizeYemotText } = require("../src/utils/yemot-text");
const { normalizePhone } = require("../src/utils/security");

const ADMIN = "0500000000";
const OTHER = "0521111111";
const TARGET = "0501234567";

function makeStore(rows = []) {
  const map = new Map(rows.map((r) => [r.phone, { ...r }]));
  return {
    calls: [],
    addSubscriber: async (phone, opts) => {
      const row = { phone, status: "active", addedAt: "2026-12-26T00:00:00.000Z", startsAt: "2026-12-26T00:00:00.000Z", expiresAt: opts?.expiresAt || "2027-01-26T00:00:00.000Z", paymentStatus: "manual", updatedAt: "2026-12-26T00:00:00.000Z", notes: opts?.notes || "", source: opts?.source || "" };
      map.set(phone, row);
      return row;
    },
    renewSubscriber: async (phone) => {
      const existing = map.get(phone);
      if (!existing || existing.status !== "active") return null;
      const row = { ...existing, expiresAt: "2027-02-26T00:00:00.000Z", updatedAt: "2026-12-26T00:00:00.000Z" };
      map.set(phone, row);
      return row;
    },
    removeSubscriber: async (phone) => {
      if (!map.has(phone)) return false;
      map.set(phone, { ...map.get(phone), status: "inactive" });
      return true;
    },
    getSubscriber: async (phone) => map.get(phone) || null,
    getTrialUsage: async () => ({ usedSeconds: 120, welcomed: true, warned: false, subscribed: false, firstSeenAt: "2026-12-26T00:00:00.000Z", updatedAt: "2026-12-26T00:00:00.000Z" })
  };
}

function makeRes() {
  const res = {
    statusCode: 200, body: "", headers: {},
    status(code) { this.statusCode = code; return this; },
    type() { return this; },
    set() { return this; },
    send(body) { this.body = String(body); return this; }
  };
  return res;
}

function makeHandler(store, { authorized = true } = {}) {
  return createSubsAdminHandler({
    supabase: store,
    adminPhones: [ADMIN],
    isAuthorized: () => authorized,
    normalizePhone,
    sanitizeYemotText,
    checkRateLimit: () => true
  });
}

async function call(handler, params) {
  const req = { query: {}, body: params };
  const res = makeRes();
  await handler(req, res);
  return res;
}

// Extract the read variable name and allowed digits from a read= reply.
function parseRead(body) {
  const m = /^read=t-(.*)=([A-Za-z0-9_]+),,(.*)$/.exec(body);
  assert.ok(m, `expected a read= reply, got: ${body.slice(0, 120)}`);
  return { text: m[1], varName: m[2], rest: m[3] };
}

test("subs-admin: non-admin caller is hung up and learns nothing", async () => {
  const store = makeStore();
  const res = await call(makeHandler(store), { ApiPhone: OTHER });
  assert.match(res.body, /go_to_folder=hangup/);
  assert.match(res.body, /מנהל המערכת בלבד/);
  assert.doesNotMatch(res.body, /מנוי/);
});

test("subs-admin: missing webhook secret is rejected", async () => {
  const store = makeStore();
  const res = await call(makeHandler(store, { authorized: false }), { ApiPhone: ADMIN });
  assert.equal(res.statusCode, 403);
});

test("subs-admin: admin entry shows the menu with a fresh key variable", async () => {
  const res = await call(makeHandler(makeStore()), { ApiPhone: ADMIN });
  const read = parseRead(res.body);
  assert.equal(read.varName, "subsKey1");
  assert.match(read.text, /להוספת מנוי הקישו 1/);
  assert.match(read.text, /להסרת מנוי הקישו 2/);
  assert.match(read.text, /לבדיקת סטטוס מנוי הקישו 3/);
  assert.match(read.text, /לחידוש מנוי לחודש נוסף הקישו 4/);
  assert.match(res.body, /1\.2\.3\.4\.0/);
});

test("subs-admin: full add flow speaks the number only to confirm, last-4 on success", async () => {
  const store = makeStore();
  const handler = makeHandler(store);
  const params = { ApiPhone: ADMIN };

  const menu = await call(handler, params);
  const menuRead = parseRead(menu.body);
  params[menuRead.varName] = "1";

  const phone = await call(handler, params);
  const phoneRead = parseRead(phone.body);
  assert.equal(phoneRead.varName, "subsPhone1");
  // vm-92 part 1: no Yemot-side readback — play_ok_mode No, so the
  // number is spoken exactly once, in the server confirm prompt.
  assert.match(phoneRead.rest, /10,9,20,No/);
  assert.doesNotMatch(phoneRead.rest, /Digits/);
  params[phoneRead.varName] = TARGET;

  const confirm = await call(handler, params);
  const confirmRead = parseRead(confirm.body);
  assert.equal(confirmRead.varName, "subsConfirm1");
  assert.match(confirmRead.text, /0 5 0 1 2 3 4 5 6 7/);
  params[confirmRead.varName] = "1";

  // vm-92 part 2: after the single confirmation, the duration menu.
  const duration = await call(handler, params);
  const durationRead = parseRead(duration.body);
  assert.equal(durationRead.varName, "subsDuration1");
  assert.match(durationRead.text, /ליום הקישו אחת/);
  assert.match(durationRead.text, /לשנה הקישו ארבע/);
  assert.match(durationRead.text, /לתאריך מותאם הקישו חמש/);
  assert.match(durationRead.rest, /1\.2\.3\.4\.5\.0/);
  params[durationRead.varName] = "3"; // one month

  const done = await call(handler, params);
  const nextMenu = parseRead(done.body);
  assert.equal(nextMenu.varName, "subsKey2");
  assert.match(nextMenu.text, /נוסף כמנוי פעיל עד/);
  assert.match(nextMenu.text, /4 5 6 7/);
  assert.doesNotMatch(nextMenu.text, /0501234567/);
  assert.doesNotMatch(nextMenu.text, /0 5 0 1 2 3 4 5 6 7/);
  const row = await store.getSubscriber(TARGET);
  assert.equal(row.status, "active");
  // A month from now (the handler computes the expiry from real now).
  const days = (new Date(row.expiresAt).getTime() - Date.now()) / 86400000;
  assert.ok(days > 27 && days < 32, `month expiry ~30d out, got ${days}d`);

  // Stale round-1 values must not leak into the next action: a status
  // check in round 2 asks for a NEW number (subsPhone2), it does not
  // reuse the number typed in round 1.
  params[nextMenu.varName] = "3";
  const statusPhone = await call(handler, params);
  const statusRead = parseRead(statusPhone.body);
  assert.equal(statusRead.varName, "subsPhone2");
});

// Drive the add flow to the duration step; the caller then sets
// subsDuration1 (and subsDate1 for key 5) and calls the handler.
async function addToDuration(store, handler, params) {
  const menu = await call(handler, params);
  params[parseRead(menu.body).varName] = "1";
  const phone = await call(handler, params);
  params[parseRead(phone.body).varName] = TARGET;
  const confirm = await call(handler, params);
  params[parseRead(confirm.body).varName] = "1";
  const duration = await call(handler, params);
  const durationRead = parseRead(duration.body);
  assert.equal(durationRead.varName, "subsDuration1");
  return params;
}

test("subs-admin: duration day/week/year set the right expiry", async () => {
  const cases = [
    ["1", 0.5, 1.5],   // one day
    ["2", 6.5, 7.5],   // one week
    ["4", 360, 370]    // one year
  ];
  for (const [key, minDays, maxDays] of cases) {
    const store = makeStore();
    const handler = makeHandler(store);
    const params = { ApiPhone: ADMIN };
    await addToDuration(store, handler, params);
    params.subsDuration1 = key;
    const done = await call(handler, params);
    assert.match(done.body, /נוסף כמנוי פעיל עד/);
    const row = await store.getSubscriber(TARGET);
    const days = (new Date(row.expiresAt).getTime() - Date.now()) / 86400000;
    assert.ok(days > minDays && days < maxDays, `key ${key}: expiry ${days}d out`);
  }
});

test("subs-admin: duration custom date in 8 digits sets that end date", async () => {
  const store = makeStore();
  const handler = makeHandler(store);
  const params = { ApiPhone: ADMIN };
  await addToDuration(store, handler, params);
  params.subsDuration1 = "5";
  const date = await call(handler, params);
  const dateRead = parseRead(date.body);
  assert.equal(dateRead.varName, "subsDate1");
  assert.match(dateRead.text, /שמונה ספרות/);
  assert.match(dateRead.rest, /8,8,20,No/);
  params[dateRead.varName] = "31012027";
  const done = await call(handler, params);
  assert.match(done.body, /נוסף כמנוי פעיל עד 31 בינואר 2027/);
  const row = await store.getSubscriber(TARGET);
  assert.equal(row.expiresAt, "2027-01-31T21:59:59.000Z");
});

test("subs-admin: custom date that is invalid or past goes back to the menu", async () => {
  for (const bad of ["32012027", "31132027", "01012020", "12345"]) {
    const store = makeStore();
    const handler = makeHandler(store);
    const params = { ApiPhone: ADMIN };
    await addToDuration(store, handler, params);
    params.subsDuration1 = "5";
    const date = await call(handler, params);
    params[parseRead(date.body).varName] = bad;
    const done = await call(handler, params);
    assert.match(done.body, /אינו תקין/);
    assert.equal(await store.getSubscriber(TARGET), null);
  }
});

test("subs-admin: duration 0 cancels and writes nothing", async () => {
  const store = makeStore();
  const handler = makeHandler(store);
  const params = { ApiPhone: ADMIN };
  await addToDuration(store, handler, params);
  params.subsDuration1 = "0";
  const done = await call(handler, params);
  const nextMenu = parseRead(done.body);
  assert.equal(nextMenu.varName, "subsKey2");
  assert.match(nextMenu.text, /בוטלה/);
  assert.equal(await store.getSubscriber(TARGET), null);
});

test("subs-admin: cancel at confirm writes nothing", async () => {
  const store = makeStore();
  const handler = makeHandler(store);
  const params = { ApiPhone: ADMIN, subsKey1: "1", subsPhone1: TARGET };
  const confirm = await call(handler, params);
  const confirmRead = parseRead(confirm.body);
  params[confirmRead.varName] = "2";
  const done = await call(handler, params);
  const nextMenu = parseRead(done.body);
  assert.equal(nextMenu.varName, "subsKey2");
  assert.match(nextMenu.text, /בוטלה/);
  assert.equal(await store.getSubscriber(TARGET), null);
});

test("subs-admin: remove flow and missing subscriber", async () => {
  const store = makeStore([
    { phone: TARGET, status: "active", addedAt: "2026-12-26T00:00:00.000Z", updatedAt: "2026-12-26T00:00:00.000Z", notes: "", source: "api" }
  ]);
  const handler = makeHandler(store);
  const params = { ApiPhone: ADMIN, subsKey1: "2", subsPhone1: TARGET, subsConfirm1: "1" };
  const done = await call(handler, params);
  const nextMenu = parseRead(done.body);
  assert.match(nextMenu.text, /בוטל/);
  assert.match(nextMenu.text, /4 5 6 7/);
  assert.equal((await store.getSubscriber(TARGET)).status, "inactive");

  const params2 = { ApiPhone: ADMIN, subsKey1: "2", subsPhone1: "0509999999", subsConfirm1: "1" };
  const done2 = await call(handler, params2);
  assert.match(done2.body, /אינו מנוי פעיל/);
});

test("subs-admin: status flow for active and non-subscriber", async () => {
  const store = makeStore([
    { phone: TARGET, status: "active", addedAt: "2026-12-26T00:00:00.000Z", startsAt: "2026-12-26T00:00:00.000Z", expiresAt: "2027-01-26T00:00:00.000Z", paymentStatus: "manual", updatedAt: "2026-12-26T00:00:00.000Z", notes: "", source: "api" }
  ]);
  const handler = makeHandler(store);
  const active = await call(handler, { ApiPhone: ADMIN, subsKey1: "3", subsPhone1: TARGET, subsConfirm1: "1" });
  assert.match(active.body, /מנוי פעיל/);
  assert.match(active.body, /26 בינואר 2027/);

  const plain = await call(handler, { ApiPhone: ADMIN, subsKey1: "3", subsPhone1: "0509999999", subsConfirm1: "1" });
  assert.match(plain.body, /אינו מנוי פעיל/);
  assert.match(plain.body, /דקות ניסיון/);
  assert.doesNotMatch(plain.body, /0509999999/);
});

test("subs-admin: invalid phone returns to a fresh menu without writing", async () => {
  const store = makeStore();
  const res = await call(makeHandler(store), { ApiPhone: ADMIN, subsKey1: "1", subsPhone1: "123" });
  const nextMenu = parseRead(res.body);
  assert.equal(nextMenu.varName, "subsKey2");
  assert.match(nextMenu.text, /אינו תקין/);
  assert.equal(await store.getSubscriber("123"), null);
});

test("subs-admin: menu 0 returns to answers menu 9/3", async () => {
  const res = await call(makeHandler(makeStore()), { ApiPhone: ADMIN, subsKey1: "0" });
  assert.match(res.body, /go_to_folder=\/9\/3$/);
  assert.doesNotMatch(res.body, /go_to_folder=\/9\/3\/4/);
});

test("subs-admin: no Roni spoken trigger opens subscriber management", async () => {
  const config = require("../src/config/index");
  assert.equal(config.subsAdminTriggers, undefined);
});

test("subs-admin: renew flow extends an active subscriber by one month", async () => {
  const store = makeStore([
    { phone: TARGET, status: "active", addedAt: "2026-12-26T00:00:00.000Z", startsAt: "2026-12-26T00:00:00.000Z", expiresAt: "2027-01-26T00:00:00.000Z", paymentStatus: "manual", updatedAt: "2026-12-26T00:00:00.000Z", notes: "", source: "api" }
  ]);
  const handler = makeHandler(store);
  const done = await call(handler, { ApiPhone: ADMIN, subsKey1: "4", subsPhone1: TARGET, subsConfirm1: "1" });
  assert.match(done.body, /חודש לחודש נוסף/);
  assert.match(done.body, /26 בפברואר 2027/);
  assert.equal((await store.getSubscriber(TARGET)).expiresAt, "2027-02-26T00:00:00.000Z");

  const missing = await call(handler, { ApiPhone: ADMIN, subsKey1: "4", subsPhone1: "0509999999", subsConfirm1: "1" });
  assert.match(missing.body, /אי אפשר לחדש/);
});

test("subs-admin: renew is refused when the payment failed", async () => {
  const store = makeStore([
    { phone: TARGET, status: "active", addedAt: "2026-12-26T00:00:00.000Z", startsAt: "2026-12-26T00:00:00.000Z", expiresAt: "2027-01-26T00:00:00.000Z", paymentStatus: "failed", updatedAt: "2026-12-26T00:00:00.000Z", notes: "", source: "api" }
  ]);
  const handler = makeHandler(store);
  const done = await call(handler, { ApiPhone: ADMIN, subsKey1: "4", subsPhone1: TARGET, subsConfirm1: "1" });
  assert.match(done.body, /התשלום נכשל או בוטל/);
  assert.equal((await store.getSubscriber(TARGET)).expiresAt, "2027-01-26T00:00:00.000Z");
});

test("subs-admin: status of a payment-failed subscriber says the charge did not go through", async () => {
  const store = makeStore([
    { phone: TARGET, status: "active", addedAt: "2026-12-26T00:00:00.000Z", startsAt: "2026-12-26T00:00:00.000Z", expiresAt: "2027-01-26T00:00:00.000Z", paymentStatus: "failed", updatedAt: "2026-12-26T00:00:00.000Z", notes: "", source: "api" }
  ]);
  const handler = makeHandler(store);
  const done = await call(handler, { ApiPhone: ADMIN, subsKey1: "3", subsPhone1: TARGET, subsConfirm1: "1" });
  assert.match(done.body, /אינו מנוי פעיל/);
  assert.match(done.body, /התשלום החודשי לא ירד/);
});
