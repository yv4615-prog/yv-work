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

// N calendar months later, same day-of-month, clamped to the end of
// the target month (31 Jan -> 28 Feb, 31 Mar -> 30 Apr). UTC math so
// the result does not depend on the server timezone.
function addMonths(iso, months, fromIso = iso) {
  const from = new Date(fromIso);
  if (Number.isNaN(from.getTime())) return null;
  const year = from.getUTCFullYear();
  const month = from.getUTCMonth();
  const day = from.getUTCDate();
  const targetMonth = month + months;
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

// One calendar month later, same day-of-month, clamped to the end of
// the target month (31 Jan -> 28 Feb, 31 Mar -> 30 Apr). UTC math so
// the result does not depend on the server timezone.
function addOneMonth(iso, fromIso = iso) {
  return addMonths(iso, 1, fromIso);
}

function addOneYear(iso, fromIso = iso) {
  return addMonths(iso, 12, fromIso);
}

// A whole number of days later, same time of day (UTC).
function addDays(iso, days, fromIso = iso) {
  const from = new Date(fromIso);
  if (Number.isNaN(from.getTime())) return null;
  return new Date(from.getTime() + days * 24 * 3600 * 1000).toISOString();
}

// Subscription duration (vm-92): "day" | "week" | "month" | "year".
// Returns the expiry ISO, or null for an unknown unit.
function addDuration(iso, unit, fromIso = iso) {
  if (unit === "day") return addDays(iso, 1, fromIso);
  if (unit === "week") return addDays(iso, 7, fromIso);
  if (unit === "month") return addOneMonth(iso, fromIso);
  if (unit === "year") return addOneYear(iso, fromIso);
  return null;
}

// Today (Israel time) as a {year, month, day} tuple, for comparing a
// custom end date the owner typed.
function todayIsraelParts(nowIso = new Date().toISOString()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jerusalem", day: "numeric", month: "numeric", year: "numeric"
  }).formatToParts(new Date(nowIso));
  const get = (type) => Number(parts.find((p) => p.type === type)?.value || 0);
  return { year: get("year"), month: get("month"), day: get("day") };
}

// Israel's UTC offset in hours at a given instant (2 in winter,
// 3 in summer). Noon UTC is safely past the 02:00 local DST switch,
// so the offset read there is the offset for that whole day.
function israelUtcOffsetHours(date) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jerusalem", hour: "numeric", hour12: false
  }).formatToParts(date);
  const hour = Number(parts.find((p) => p.type === "hour")?.value || 0);
  return (hour - date.getUTCHours() + 24) % 24;
}

// Parse a custom end date the owner typed as 8 digits DDMMYYYY
// (vm-92, key 5). Returns the expiry ISO — 23:59:59 Israel time on
// the chosen day, so the subscription stays valid through that whole
// day AND formatExpiryHebrew speaks the chosen date (a midnight-UTC
// expiry would display as the next day) — or null when the value is
// not 8 digits, not a real calendar date, or before today.
function parseCustomExpiryDate(digits, nowIso = new Date().toISOString()) {
  const clean = String(digits || "").replace(/\D/g, "");
  if (!/^\d{8}$/.test(clean)) return null;
  const day = Number(clean.slice(0, 2));
  const month = Number(clean.slice(2, 4));
  const year = Number(clean.slice(4, 8));
  if (year < 2026 || year > 2100 || month < 1 || month > 12 || day < 1) return null;
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) {
    return null; // e.g. 31 February — not a real date.
  }
  const today = todayIsraelParts(nowIso);
  if (year < today.year
    || (year === today.year && month < today.month)
    || (year === today.year && month === today.month && day < today.day)) {
    return null; // past date.
  }
  const offset = israelUtcOffsetHours(new Date(Date.UTC(year, month - 1, day, 12, 0, 0)));
  return new Date(Date.UTC(year, month - 1, day, 23 - offset, 59, 59)).toISOString();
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
  addOneYear,
  addDays,
  addDuration,
  parseCustomExpiryDate,
  formatExpiryHebrew,
  normalizePaymentStatus,
  subscriberExpiredReason,
  isSubscriberActive,
  PAYMENT_STATUSES
};
