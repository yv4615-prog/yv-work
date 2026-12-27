"use strict";

// Subscriber records for Roni (extension 1), 18 NIS/month plan.
// A subscriber is exempt from the 10-minute free-trial limit: the trial
// record's `subscribed` flag is set/cleared together with the subscriber
// row (see services/supabase.js), and the call flow reads that flag —
// but the flag alone is NOT the source of truth for validity. Every call
// re-checks the subscriber row itself (see routes/voice.js
// loadTrialRecord), so an expired or payment-failed subscription stops
// exempting the caller even if the flag was never cleared.
//
// Validity rules (user decisions, 2026-12-26):
// - A manually added subscriber is valid for exactly one calendar month
//   from the add date (startsAt -> expiresAt). After that the
//   subscription lapses automatically; the owner renews it manually
//   from the phone (extension 9/3/4, key 4) for one more month.
// - If the monthly card charge fails / is cancelled / the card expired,
//   paymentStatus becomes 'failed' / 'cancelled' and the subscription
//   lapses at once, even inside its month. The caller then falls back
//   to the remaining free-trial minutes, and after those to the payment
//   message. Cash/manual subscribers have paymentStatus 'manual' and
//   are never failed by billing.
// Pure helpers only, so they can be unit-tested without Supabase.

const { normalizePhone } = require("./security");

// Returns the normalized digits, or "" when the value is not a usable phone.
function normalizeSubscriberPhone(value) {
  const digits = normalizePhone(value);
  return digits.length >= 9 && digits.length <= 15 ? digits : "";
}

function isValidSubscriberPhone(value) {
  return normalizeSubscriberPhone(value).length > 0;
}

// One calendar month later, same day-of-month, clamped to the end of
// the target month (31 Jan -> 28 Feb, 31 Mar -> 30 Apr). UTC math so
// the result does not depend on the server timezone.
function addOneMonth(iso, fromIso = iso) {
  const from = new Date(fromIso);
  if (Number.isNaN(from.getTime())) return null;
  const year = from.getUTCFullYear();
  const month = from.getUTCMonth();
  const day = from.getUTCDate();
  const targetMonth = month + 1;
  const targetYear = year + Math.floor(targetMonth / 12);
  const targetMonthIndex = ((targetMonth % 12) + 12) % 12;
  const daysInTarget = new Date(Date.UTC(targetYear, targetMonthIndex + 1, 0)).getUTCDate();
  const targetDay = Math.min(day, daysInTarget);
  const out = new Date(Date.UTC(
    targetYear, targetMonthIndex, targetDay,
    from.getUTCHours(), from.getUTCMinutes(), from.getUTCSeconds(), from.getUTCMilliseconds()
  ));
  return out.toISOString();
}

const HEBREW_MONTHS = [
  "ינואר", "פברואר", "מרץ", "אפריל", "מאי", "יוני",
  "יולי", "אוגוסט", "ספטמבר", "אוקטובר", "נובמבר", "דצמבר"
];

// "26 בינואר 2027" in Israel time — spoken in status/renew replies.
function formatExpiryHebrew(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jerusalem", day: "numeric", month: "numeric", year: "numeric"
  }).formatToParts(date);
  const get = (type) => Number(parts.find((p) => p.type === type)?.value || 0);
  const day = get("day");
  const month = get("month");
  const year = get("year");
  if (!day || !month || !year) return "";
  return `${day} ב${HEBREW_MONTHS[month - 1]} ${year}`;
}

const PAYMENT_STATUSES = ["manual", "paid", "failed", "cancelled"];

function normalizePaymentStatus(value) {
  return PAYMENT_STATUSES.includes(value) ? value : "manual";
}

// Normalize a row from either store: the dedicated `subscribers` table
// (snake_case columns) or the memory_facts fallback (JSON content).
function normalizeSubscriberRecord(raw, nowIso = new Date().toISOString()) {
  if (!raw || typeof raw !== "object") return null;
  let data = raw;
  if (typeof raw.content === "string") {
    try {
      data = { ...JSON.parse(raw.content), phone: raw.fact_key };
    } catch (_) {
      return null;
    }
  }
  const phone = normalizeSubscriberPhone(data.phone);
  if (!phone) return null;
  const status = data.status === "inactive" ? "inactive" : "active";
  const startsAt = data.startsAt || data.starts_at || data.addedAt || data.added_at || nowIso;
  const expiresAt = data.expiresAt || data.expires_at || null;
  const paymentStatus = normalizePaymentStatus(data.paymentStatus || data.payment_status);
  const record = {
    phone,
    status,
    addedAt: data.addedAt || data.added_at || startsAt,
    startsAt,
    expiresAt,
    paymentStatus,
    lastPaymentAt: data.lastPaymentAt || data.last_payment_at || null,
    lastPaymentFailureAt: data.lastPaymentFailureAt || data.last_payment_failure_at || null,
    updatedAt: data.updatedAt || data.updated_at || raw.updated_at || nowIso,
    notes: String(data.notes || "").slice(0, 200),
    source: String(data.source || "").slice(0, 60)
  };
  record.active = isSubscriberActive(record, nowIso);
  record.expiredReason = subscriberExpiredReason(record, nowIso);
  return record;
}

// Why a subscriber is NOT currently valid: null = valid.
// 'inactive' (removed), 'payment_failed', 'cancelled', 'expired'.
// Order matters: a failed payment lapses the subscription even before
// its month ends, and beats the date reason in messages.
function subscriberExpiredReason(record, nowIso = new Date().toISOString()) {
  if (!record) return "inactive";
  if (record.status !== "active") return "inactive";
  if (record.paymentStatus === "failed") return "payment_failed";
  if (record.paymentStatus === "cancelled") return "cancelled";
  if (record.expiresAt && new Date(nowIso).getTime() >= new Date(record.expiresAt).getTime()) return "expired";
  return null;
}

// Effective validity, checked on every call. A legacy row with no
// expiresAt (added before the one-month rule) stays valid until it is
// removed or its payment fails; the first renewal after that sets a
// one-month expiry.
function isSubscriberActive(record, nowIso = new Date().toISOString()) {
  return subscriberExpiredReason(record, nowIso) === null;
}

// Only the last 4 digits ever go into spoken replies or logs.
function maskPhoneForSpeech(phone) {
  const last4 = String(phone || "").replace(/\D/g, "").slice(-4);
  return last4 ? last4.split("").join(" ") : "";
}

module.exports = {
  normalizeSubscriberPhone,
  isValidSubscriberPhone,
  normalizeSubscriberRecord,
  maskPhoneForSpeech,
  addOneMonth,
  formatExpiryHebrew,
  normalizePaymentStatus,
  subscriberExpiredReason,
  isSubscriberActive,
  PAYMENT_STATUSES
};
