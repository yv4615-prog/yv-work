"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  normalizeSubscriberPhone,
  isValidSubscriberPhone,
  normalizeSubscriberRecord,
  maskPhoneForSpeech,
  addOneMonth,
  addOneYear,
  addDays,
  addDuration,
  parseCustomExpiryDate,
  formatExpiryHebrew,
  isSubscriberActive,
  subscriberExpiredReason
} = require("../src/utils/subscribers");
const { createAssistantTools } = require("../src/services/assistant");
const { normalizePhone } = require("../src/utils/security");

// Minimal stand-in for the server's normalizeText: the command phrases used
// here carry no final letters, so lowercase + space collapsing is enough.
const normalizeText = (text) => String(text || "").toLowerCase().replace(/\s+/g, " ").trim();

function makeTools(subscriberStore) {
  const supabase = {
    addSubscriber: async (phone, opts) => subscriberStore.add(phone, opts),
    removeSubscriber: async (phone) => subscriberStore.remove(phone),
    getSubscriber: async (phone) => subscriberStore.get(phone),
    listSubscribers: async () => subscriberStore.list()
  };
  const tools = createAssistantTools({
    axios: {},
    config: {},
    supabase,
    safeErrorMeta: (err) => String(err?.message || err),
    normalizeText,
    normalizePhone,
    callGeminiSimple: async () => { throw new Error("no AI in tests"); },
    generateAndUploadGoogleTts: async () => null,
    sendYemotFileResponse: () => {},
    sendYemotTtsResponse: () => {},
    GEMINI_DEFAULT_MODEL: "test-model",
    GEMINI_FAST_MODEL: "test-fast",
    GEMINI_SMART_MODEL: "test-smart",
    ADMIN_PHONE: "0500000000",
    ADMIN_PASSWORD: "secret",
    localBannedUsers: new Map()
  });
  return tools;
}

function makeStore(rows = []) {
  const map = new Map(rows.map((r) => [r.phone, { ...r }]));
  return {
    calls: [],
    add: async (phone, opts) => {
      const row = { phone, status: "active", addedAt: "2026-12-26T00:00:00.000Z", updatedAt: "2026-12-26T00:00:00.000Z", notes: opts?.notes || "", source: opts?.source || "" };
      map.set(phone, row);
      return row;
    },
    remove: async (phone) => {
      if (!map.has(phone)) return false;
      map.set(phone, { ...map.get(phone), status: "inactive" });
      return true;
    },
    get: async (phone) => map.get(phone) || null,
    list: async () => [...map.values()].filter((r) => r.status === "active")
  };
}

test("subscriber phone validation normalizes Israeli numbers", () => {
  assert.equal(normalizeSubscriberPhone("0501234567"), "0501234567");
  assert.equal(normalizeSubscriberPhone("+972501234567"), "0501234567");
  assert.equal(normalizeSubscriberPhone("972-50-123-4567"), "0501234567");
  assert.equal(normalizeSubscriberPhone("abc"), "");
  assert.equal(normalizeSubscriberPhone("123"), "");
  assert.equal(isValidSubscriberPhone("0501234567"), true);
  assert.equal(isValidSubscriberPhone(""), false);
});

test("normalizeSubscriberRecord handles the table row and the memory_facts fallback", () => {
  const fromTable = normalizeSubscriberRecord({
    phone: "0501234567", status: "active",
    added_at: "2026-12-26T00:00:00.000Z", updated_at: "2026-12-26T00:00:00.000Z",
    notes: "paid", source: "api"
  });
  assert.equal(fromTable.phone, "0501234567");
  assert.equal(fromTable.status, "active");
  assert.equal(fromTable.notes, "paid");

  const fromFallback = normalizeSubscriberRecord({
    fact_key: "0501234567",
    content: JSON.stringify({ status: "inactive", addedAt: "2026-12-25T00:00:00.000Z", notes: "", source: "phone-admin" }),
    updated_at: "2026-12-26T00:00:00.000Z"
  });
  assert.equal(fromFallback.phone, "0501234567");
  assert.equal(fromFallback.status, "inactive");
  assert.equal(fromFallback.source, "phone-admin");

  assert.equal(normalizeSubscriberRecord(null), null);
  assert.equal(normalizeSubscriberRecord({ phone: "xyz" }), null);
});

test("maskPhoneForSpeech only reveals the last four digits", () => {
  assert.equal(maskPhoneForSpeech("0501234567"), "4 5 6 7");
  assert.equal(maskPhoneForSpeech(""), "");
});

test("subscriber expiry: one calendar month from the add date", () => {
  assert.equal(addOneMonth("2026-12-26T10:00:00.000Z"), "2027-01-26T10:00:00.000Z");
  assert.equal(addOneMonth("2026-01-31T10:00:00.000Z"), "2026-02-28T10:00:00.000Z");
  assert.equal(addOneMonth("2026-03-31T10:00:00.000Z"), "2026-04-30T10:00:00.000Z");
  assert.equal(addOneMonth("2026-12-31T10:00:00.000Z"), "2027-01-31T10:00:00.000Z");
  assert.equal(formatExpiryHebrew("2027-01-26T00:00:00.000Z"), "26 בינואר 2027");
});

test("subscriber duration (vm-92): day, week, month, year from the add date", () => {
  const now = "2026-12-31T10:00:00.000Z";
  assert.equal(addDuration(now, "day"), "2027-01-01T10:00:00.000Z");
  assert.equal(addDuration(now, "week"), "2027-01-07T10:00:00.000Z");
  assert.equal(addDuration(now, "month"), "2027-01-31T10:00:00.000Z");
  assert.equal(addDuration(now, "year"), "2027-12-31T10:00:00.000Z");
  assert.equal(addOneYear("2024-02-29T10:00:00.000Z"), "2025-02-28T10:00:00.000Z");
  assert.equal(addDays(now, 3), "2027-01-03T10:00:00.000Z");
  assert.equal(addDuration(now, "decade"), null);
});

test("subscriber custom end date (vm-92): 8 digits DDMMYYYY, valid and future only", () => {
  const now = "2026-12-31T10:00:00.000Z"; // 31 Dec 2026, Israel time
  // Expiry is 23:59:59 Israel time on the chosen day, so the
  // subscription stays valid through that day and the Hebrew date
  // spoken back is the chosen date (winter offset +2, summer +3).
  assert.equal(parseCustomExpiryDate("31012027", now), "2027-01-31T21:59:59.000Z");
  assert.equal(formatExpiryHebrew(parseCustomExpiryDate("31012027", now)), "31 בינואר 2027");
  assert.equal(parseCustomExpiryDate("01012027", now), "2027-01-01T21:59:59.000Z");
  assert.equal(parseCustomExpiryDate("31122026", now), "2026-12-31T21:59:59.000Z");
  assert.equal(parseCustomExpiryDate("31072027", now), "2027-07-31T20:59:59.000Z");
  assert.equal(formatExpiryHebrew(parseCustomExpiryDate("31072027", now)), "31 ביולי 2027");
  assert.equal(parseCustomExpiryDate("32012027", now), null); // day 32
  assert.equal(parseCustomExpiryDate("31022027", now), null); // 31 February
  assert.equal(parseCustomExpiryDate("31132027", now), null); // month 13
  assert.equal(parseCustomExpiryDate("30122026", now), null); // past date
  assert.equal(parseCustomExpiryDate("12345", now), null); // not 8 digits
  assert.equal(parseCustomExpiryDate("", now), null);
});

test("subscriber validity: month end, failed payment and cancellation all lapse it", () => {
  const base = { phone: "0501234567", status: "active", addedAt: "2026-12-26T00:00:00.000Z", startsAt: "2026-12-26T00:00:00.000Z", expiresAt: "2027-01-26T00:00:00.000Z", paymentStatus: "manual" };
  assert.equal(isSubscriberActive(base, "2027-01-25T00:00:00.000Z"), true);
  assert.equal(subscriberExpiredReason(base, "2027-01-25T00:00:00.000Z"), null);
  assert.equal(isSubscriberActive(base, "2027-01-26T00:00:00.000Z"), false);
  assert.equal(subscriberExpiredReason(base, "2027-01-26T00:00:00.000Z"), "expired");
  assert.equal(subscriberExpiredReason({ ...base, paymentStatus: "failed" }, "2027-01-10T00:00:00.000Z"), "payment_failed");
  assert.equal(isSubscriberActive({ ...base, paymentStatus: "failed" }, "2027-01-10T00:00:00.000Z"), false);
  assert.equal(subscriberExpiredReason({ ...base, paymentStatus: "cancelled" }, "2027-01-10T00:00:00.000Z"), "cancelled");
  // A legacy row with no expiry stays valid until removed or failed.
  assert.equal(isSubscriberActive({ ...base, expiresAt: null }, "2027-06-01T00:00:00.000Z"), true);
  assert.equal(isSubscriberActive({ ...base, status: "inactive" }, "2027-01-10T00:00:00.000Z"), false);
});

test("normalizeSubscriberRecord carries dates, payment status and effective validity", () => {
  const row = normalizeSubscriberRecord({
    phone: "0501234567", status: "active",
    added_at: "2026-12-26T00:00:00.000Z", starts_at: "2026-12-26T00:00:00.000Z",
    expires_at: "2027-01-26T00:00:00.000Z", payment_status: "failed"
  }, "2027-01-10T00:00:00.000Z");
  assert.equal(row.startsAt, "2026-12-26T00:00:00.000Z");
  assert.equal(row.expiresAt, "2027-01-26T00:00:00.000Z");
  assert.equal(row.paymentStatus, "failed");
  assert.equal(row.active, false);
  assert.equal(row.expiredReason, "payment_failed");
});

test("admin voice: subscriber commands redirect to extension 9/3/4, never manage via Roni", async () => {
  const { handleAdminCommand } = makeTools(makeStore());
  for (const phrase of ["הוסף מנוי 0501234567", "בטל מנוי 0501234567", "בדוק מנוי 0501234567", "רשימת מנויים", "כמה מנויים"]) {
    const reply = await handleAdminCommand({ norm: phrase, session: {}, keys: {} });
    assert.match(reply, /שלוחה 9, ואז 3 ואז 4/);
  }
  assert.equal(await makeStore().get("0501234567"), null);
});


