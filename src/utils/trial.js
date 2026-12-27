"use strict";

// Free-trial accounting for the WHOLE system (extensions 1-5):
// Roni, news, songs, podcasts and info share ONE 10-minute trial per
// caller number, cumulative across all of them. One subscription
// (18 NIS/month) opens everything. See services/trial-store.js
// (shared store) and routes/trial-gate.js (GET /trial/check,
// GET /trial/gate) for the cross-extension wiring.
//
// Trial (2026-12-27, owner's decision): Roni (1) and news (2) are
// open during the trial; songs (3), podcasts (4) and info (5) are
// subscriber-only — a trial caller entering them hears the locked
// message (lockedMessage below) and consumes NO trial time.
// Subscribers, owners/admins and TRIAL_EXEMPT_PHONES use everything.
//
// Exhaustion is only ever checked at the start of a webhook turn, never
// while an answer is being generated or played, so a caller always hears
// the current answer to the end before the trial-end message.

// Cash only (2026-12-27): card clearing was removed from the line at
// the owner's request; a subscription is 18 NIS/month paid in cash to
// the system admin (cash subscribers are managed in extension 9/3/4).
const DEFAULT_PAYMENT_INSTRUCTIONS =
  "התשלום הוא במזומן מול מנהל המערכת";

// Extensions that are subscriber-only during the trial (locked):
// songs (3), podcasts (4) and info (5). Roni (1) and news (2) are
// open in the trial. Anything else (root, empty, unknown) is open —
// locking must never happen by accident.
const TRIAL_LOCKED_EXTS = new Set(["3", "4", "5"]);

function isTrialLockedExt(ext) {
  return TRIAL_LOCKED_EXTS.has(String(ext || "").trim());
}

function parsePositiveNumber(value, fallback) {
  const n = Number.parseFloat(String(value ?? "").trim());
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function getTrialConfig(env = process.env) {
  const minutes = parsePositiveNumber(env.TRIAL_MINUTES, 10);
  const warningMinutes = Math.min(
    parsePositiveNumber(env.TRIAL_WARNING_MINUTES, 2),
    minutes
  );
  const priceNis = parsePositiveNumber(env.TRIAL_PRICE_NIS, 18);
  return {
    enabled: String(env.TRIAL_ENABLED ?? "true").trim().toLowerCase() !== "false",
    minutes,
    limitSeconds: Math.round(minutes * 60),
    warningSeconds: Math.round(warningMinutes * 60),
    priceNis,
    paymentInstructions:
      String(env.TRIAL_PAYMENT_INSTRUCTIONS || "").trim() || DEFAULT_PAYMENT_INSTRUCTIONS,
    welcomeMessage: String(env.TRIAL_WELCOME_MESSAGE || "").trim() || null,
    endMessage: String(env.TRIAL_END_MESSAGE || "").trim() || null,
    exemptPhones: new Set(
      String(env.TRIAL_EXEMPT_PHONES || "")
        .split(",")
        .map((p) => {
          let digits = p.replace(/\D/g, "");
          if (digits.startsWith("972")) digits = "0" + digits.slice(3);
          return digits;
        })
        .filter(Boolean)
    )
  };
}

function emptyTrialRecord(nowIso = new Date().toISOString()) {
  return {
    usedSeconds: 0,
    welcomed: false,
    warned: false,
    subscribed: false,
    // Set by the call flow (not stored) when a previously-subscribed
    // caller is found lapsed: 'expired' | 'payment_failed' |
    // 'cancelled' | 'removed' (subscriber row gone out-of-band).
    subscriberExpired: false,
    subscriberExpiredReason: null,
    firstSeenAt: nowIso,
    updatedAt: nowIso
  };
}

function normalizeTrialRecord(raw, nowIso = new Date().toISOString()) {
  const base = emptyTrialRecord(nowIso);
  if (!raw || typeof raw !== "object") return base;
  const used = Number.parseFloat(raw.usedSeconds ?? raw.used_seconds);
  const reason = raw.subscriberExpiredReason || null;
  return {
    usedSeconds: Number.isFinite(used) && used > 0 ? Math.round(used) : 0,
    welcomed: Boolean(raw.welcomed),
    warned: Boolean(raw.warned),
    subscribed: Boolean(raw.subscribed),
    subscriberExpired: Boolean(raw.subscriberExpired) && reason !== null,
    subscriberExpiredReason: ["expired", "payment_failed", "cancelled", "removed"].includes(reason) ? reason : null,
    firstSeenAt: raw.firstSeenAt || raw.first_seen_at || base.firstSeenAt,
    updatedAt: raw.updatedAt || raw.updated_at || base.updatedAt
  };
}

// State for a caller at the start of a turn, after this turn's elapsed
// delta has already been added to usedSeconds.
function trialState(record, config) {
  const usedSeconds = Math.max(0, Math.round(record?.usedSeconds || 0));
  const remainingSeconds = Math.max(0, config.limitSeconds - usedSeconds);
  const exhausted = !record?.subscribed && remainingSeconds <= 0;
  const warningDue =
    !exhausted &&
    !record?.subscribed &&
    !record?.warned &&
    remainingSeconds <= config.warningSeconds;
  return { usedSeconds, remainingSeconds, exhausted, warningDue };
}

// Elapsed seconds between two webhook turns of the same call, capped so a
// line left open (or a very long answer) cannot burn the whole trial in
// one gap, and never negative.
function turnDeltaSeconds(lastAtMs, nowMs, capSeconds = 240) {
  if (!Number.isFinite(lastAtMs) || !Number.isFinite(nowMs)) return 0;
  const delta = (nowMs - lastAtMs) / 1000;
  if (delta <= 0) return 0;
  return Math.min(Math.round(delta), capSeconds);
}

function welcomeMessage(config) {
  if (config.welcomeMessage) return config.welcomeMessage;
  return (
    `ברוך הבא. יש לך ${config.minutes} דקות ניסיון חינם להתנסות במערכת. ` +
    `אחרי הניסיון, המנוי הוא ${config.priceNis} שקלים בחודש בלבד`
  );
}

function warningMessage(config) {
  const mins = Math.max(1, Math.round(config.warningSeconds / 60));
  return (
    `שים לב, נשארו לך כ${mins === 1 ? "דקה אחת" : `${mins} דקות`} מהניסיון החינם. ` +
    `אחר כך אפשר להמשיך במנוי של ${config.priceNis} שקלים בחודש`
  );
}

function endMessage(config) {
  if (config.endMessage) return config.endMessage;
  return (
    `יום הטעימה החינם הסתיים, תודה שהתנסית במערכת. ` +
    `כדי להמשיך להשתמש במערכת אפשר לעשות מנוי ב${config.priceNis} שקלים לחודש. ` +
    `${config.paymentInstructions}. ` +
    `להאזנה חוזרת הקישו 2, לסיום הקישו 0`
  );
}

// Heard at the start of a call by a caller whose subscription lapsed
// (month ended, or the monthly charge failed / was cancelled), while
// they still have free-trial minutes left. The trial then runs as
// usual; when it too is exhausted, expiredEndMessage() is heard.
function subscriberExpiredNotice(config, reason) {
  if (reason === "payment_failed") {
    return (
      `שים לב, המנוי שלך הסתיים כי התשלום החודשי של ${config.priceNis} שקלים לא ירד. ` +
      `אפשר לעדכן אמצעי תשלום מול מנהל המערכת ולחדש את המנוי`
    );
  }
  if (reason === "cancelled") {
    return `שים לב, המנוי שלך בוטל. אפשר לחדש אותו מול מנהל המערכת`;
  }
  if (reason === "removed") {
    return `שים לב, המנוי שלך הוסר. אפשר לחדש אותו מול מנהל המערכת`;
  }
  return `שים לב, תקופת המנוי שלך הסתיימה. אפשר לחדש אותו מול מנהל המערכת`;
}

// Heard instead of the generic trial-end message when the caller's
// trial is exhausted AND they previously had a lapsed subscription.
function expiredEndMessage(config, reason) {
  const why = reason === "payment_failed"
    ? `התשלום החודשי של ${config.priceNis} שקלים לא ירד, ולכן המנוי הופסק. `
    : reason === "cancelled"
      ? `המנוי בוטל. `
      : reason === "removed"
        ? `המנוי הוסר. `
        : `תקופת המנוי הסתיימה. `;
  return (
    `יום הטעימה החינם הסתיים. ${why}` +
    `כדי להמשיך להשתמש במערכת אפשר לחדש את המנוי ב${config.priceNis} שקלים לחודש. ` +
    `${config.paymentInstructions}. ` +
    `להאזנה חוזרת הקישו 2, לסיום הקישו 0`
  );
}

function paymentRepeatMessage(config) {
  return (
    `המנוי הוא ${config.priceNis} שקלים לחודש. ${config.paymentInstructions}. ` +
    `להאזנה חוזרת הקישו 2, לסיום הקישו 0`
  );
}

// Heard by a trial caller (trial minutes left, not a subscriber)
// entering songs (3), podcasts (4) or info (5): those extensions are
// subscriber-only during the trial. No trial time is consumed by the
// locked message itself. Keypad: 2 = hear it again, 0 = back to the
// main menu. The same text is re-issued on repeat.
function lockedMessage(config, ext) {
  const e = String(ext || "").trim();
  const subject = e === "3" ? "השירים פתוחים למנויים בלבד"
    : e === "4" ? "הפודקאסטים פתוחים למנויים בלבד"
    : e === "5" ? "המידע פתוח למנויים בלבד"
    : "השלוחה הזו פתוחה למנויים בלבד";
  return (
    `${subject}. ` +
    `מנוי ב${config.priceNis} שקלים לחודש, בתשלום במזומן מול מנהל המערכת. ` +
    `להאזנה חוזרת הקישו 2, לחזרה לתפריט הראשי הקישו 0`
  );
}

function goodbyeMessage() {
  return "תודה שהתנסית. להתראות";
}

module.exports = {
  DEFAULT_PAYMENT_INSTRUCTIONS,
  TRIAL_LOCKED_EXTS,
  isTrialLockedExt,
  getTrialConfig,
  emptyTrialRecord,
  normalizeTrialRecord,
  trialState,
  turnDeltaSeconds,
  welcomeMessage,
  warningMessage,
  endMessage,
  subscriberExpiredNotice,
  expiredEndMessage,
  paymentRepeatMessage,
  lockedMessage,
  goodbyeMessage
};
