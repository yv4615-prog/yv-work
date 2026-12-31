"use strict";

// Phone DTMF menu for subscriber management (extension 9/3/4).
// Reached by dialling 8 then 4 (unannounced, like 8/9). NOT via Roni.
//
// Owner-only, two layers: the Yemot extension carries a whitelist with
// the admin number only, and this handler additionally requires the
// caller ID to be in ADMIN_PHONES ("אימות מספר מנהל") plus the webhook
// secret (isAuthorized, same as the voice webhook). A non-admin caller
// is hung up with a generic message and learns nothing.
//
// The menu is pure keypad, no speech recognition: the admin types the
// subscriber's number (proven 9-10 digit read shape from the songs
// extension share flow), confirms by key, and the number is added,
// removed, or checked through the same supabase subscriber store the
// REST admin API uses (add also sets the trial record's `subscribed`
// flag, so the number is exempt from the 10-minute trial at once).
//
// State lives in Yemot's accumulated request params, like the trial
// keypad (trialKeyN) and recording rounds (path_N): menu choice is
// subsKey<N>, the entered number subsPhone<N>, the confirmation
// subsConfirm<N>, one round per menu visit. Only the highest round is
// ever read, so stale values from earlier rounds cannot leak into a
// later action. Every read mints a fresh variable name, or Yemot
// resends the old digit in a loop (see the songs key-freeze fix).
//
// Privacy: no subscriber list is ever spoken or returned here, only
// the status of the single number the admin just entered. The full
// number is spoken back digit-by-digit exactly once, in the confirm
// prompt, so a typo is caught before anything is written. Success and
// status messages speak only the last four digits, like the voice
// admin subscriber commands.

const { normalizeSubscriberPhone, maskPhoneForSpeech, formatExpiryHebrew, isSubscriberActive, addDuration, parseCustomExpiryDate } = require("../utils/subscribers");
const { getTrialConfig, normalizeTrialRecord, trialState } = require("../utils/trial");

const MENU_TEXT =
  "ניהול מנויים. להוספת מנוי הקישו 1. להסרת מנוי הקישו 2. " +
  "לבדיקת סטטוס מנוי הקישו 3. לחידוש מנוי לחודש נוסף הקישו 4. ליציאה הקישו 0.";
const PHONE_TEXT =
  "הקישו את מספר הטלפון של המנוי, עשר ספרות, וסולמית בסיום.";
const INVALID_PHONE_TEXT =
  "המספר שהוקש אינו תקין. נסו שוב.";
const DURATION_TEXT =
  "בחרו את משך המנוי. ליום הקישו אחת. לשבוע הקישו שתיים. לחודש הקישו שלוש. לשנה הקישו ארבע. לתאריך מותאם הקישו חמש. לביטול הקישו אפס.";
const CUSTOM_DATE_TEXT =
  "הקישו את תאריך הסיום בשמונה ספרות, יום חודש שנה. לדוגמה, 31012027 לסוף ינואר 2027.";
const INVALID_DATE_TEXT =
  "התאריך שהוקש אינו תקין. הקישו תאריך עתידי בשמונה ספרות.";
const CANCELLED_TEXT = "הפעולה בוטלה.";
const ERROR_TEXT = "אירעה שגיאה, נסו שוב.";
const EXIT_TEXT = "יוצא מניהול מנויים, חוזר לתשובות מחיים.";
const NOT_ADMIN_TEXT = "השלוחה מיועדת למנהל המערכת בלבד.";
const NO_PHONE_TEXT = "לא זיהיתי מספר טלפון תקין. נא לפנות למנהל המערכת.";
const RATE_TEXT = "חרגת ממספר הפניות המותר.";

function spacedDigits(phone) {
  return String(phone || "").replace(/\D/g, "").split("").join(" ");
}

function confirmText(action, phone) {
  const digits = spacedDigits(phone);
  if (action === "1") return `המספר שהוקש הוא ${digits}. להוספת המנוי הקישו 1. לביטול הקישו 2.`;
  if (action === "2") return `המספר שהוקש הוא ${digits}. להסרת המנוי הקישו 1. לביטול הקישו 2.`;
  if (action === "4") return `המספר שהוקש הוא ${digits}. לחידוש המנוי לחודש נוסף הקישו 1. לביטול הקישו 2.`;
  return `המספר שהוקש הוא ${digits}. לבדיקה הקישו 1. לביטול הקישו 2.`;
}

// "עד 26 בינואר 2027", or "" when the row carries no expiry (legacy).
function expiryText(row) {
  const text = row && row.expiresAt ? formatExpiryHebrew(row.expiresAt) : "";
  return text ? ` עד ${text}` : "";
}

// Why a stored row is not currently valid, in words for the owner.
function lapsedNote(row) {
  if (!row || row.status !== "active") return "";
  if (row.paymentStatus === "failed") return " התשלום החודשי לא ירד.";
  if (row.paymentStatus === "cancelled") return " המנוי בוטל בתשלום.";
  if (row.expiresAt) return ` המנוי פג ב${formatExpiryHebrew(row.expiresAt)}.`;
  return "";
}

function highestParamIndex(params, base) {
  let best = 0;
  for (const key of Object.keys(params || {})) {
    const m = /^([A-Za-z]+)(\d+)$/.exec(key);
    if (m && m[1] === base) best = Math.max(best, parseInt(m[2], 10) || 0);
  }
  return best;
}

function createSubsAdminHandler(deps) {
  const {
    supabase, adminPhones, isAuthorized, normalizePhone,
    sanitizeYemotText, checkRateLimit
  } = deps;

  const clean = (text, max = 500) => sanitizeYemotText(text, max);

  function sendTts(res, text, folder) {
    res.set("Content-Type", "text/plain; charset=utf-8");
    return res.send(`id_list_message=t-${clean(text)}&go_to_folder=/${folder}`);
  }

  function sendHangup(res, text) {
    res.set("Content-Type", "text/plain; charset=utf-8");
    return res.send(`id_list_message=t-${clean(text)}&go_to_folder=hangup`);
  }

  // Proven keypad shape from the media service (trial-end prompt):
  // read=t-<text>=<var>,,1,1,<timeout>,No,no,no,,<allowed>,,Ok,<none>
  function sendKeypad(res, text, varName, allowed, timeoutSeconds = 20, noneValue = "end") {
    const safeVar = /^[A-Za-z][A-Za-z0-9_]*$/.test(String(varName || "")) ? String(varName) : "key1";
    const digits = (Array.isArray(allowed) ? allowed : ["1", "0"])
      .map((d) => String(d).trim())
      .filter((d) => /^[0-9*#]$/.test(d))
      .join(".") || "1.0";
    const timeout = Math.max(3, Math.min(120, Number.parseInt(timeoutSeconds, 10) || 20));
    const none = /^[A-Za-z0-9_#*]+$/.test(String(noneValue || "")) ? String(noneValue) : "end";
    res.set("Content-Type", "text/plain; charset=utf-8");
    return res.send(
      "read=t-" + clean(text) + "=" +
      [safeVar, "", "1", "1", String(timeout), "No", "no", "no", "", digits, "", "Ok", none].join(",")
    );
  }

  // Proven 9-10 digit phone shape from the songs share flow (music.js):
  // Yemot read params are max,min (not min,max); digits_allowed must
  // stay EMPTY for a multi-digit entry.
  //
  // play_ok_mode is No (vm-92): Yemot must NOT read the number back
  // digit-by-digit after it is typed — that was the second, Yemot-side
  // confirmation. The server-side confirm prompt (confirmText) speaks
  // the number once, and that is the only confirmation.
  function sendPhoneRead(res, text, varName) {
    const safeVar = /^[A-Za-z][A-Za-z0-9_]*$/.test(String(varName || "")) ? String(varName) : "phone1";
    res.set("Content-Type", "text/plain; charset=utf-8");
    return res.send(
      "read=t-" + clean(text) + "=" +
      [safeVar, "", "10", "9", "20", "No", "yes", "no", "", "", "", "Ok", "0"].join(",")
    );
  }

  // 8-digit custom end date (DDMMYYYY), same shape as the phone read,
  // play_ok_mode No: the success message speaks the parsed date, so a
  // typo is heard right after the add.
  function sendDateRead(res, text, varName) {
    const safeVar = /^[A-Za-z][A-Za-z0-9_]*$/.test(String(varName || "")) ? String(varName) : "date1";
    res.set("Content-Type", "text/plain; charset=utf-8");
    return res.send(
      "read=t-" + clean(text) + "=" +
      [safeVar, "", "8", "8", "20", "No", "yes", "no", "", "", "", "Ok", "0"].join(",")
    );
  }

  // One api response is one Yemot step, so a result is spoken as the
  // lead-in of the next menu prompt, not as a separate TTS response
  // (a second res.send would crash with "headers already sent").
  function menuRead(res, round, leadText) {
    const text = leadText ? `${leadText} ${MENU_TEXT}` : MENU_TEXT;
    return sendKeypad(res, text, `subsKey${round}`, ["1", "2", "3", "4", "0"]);
  }

  async function handler(req, res) {
    try {
      if (!isAuthorized(req)) return res.status(403).type("text/plain").send("forbidden");
      const params = { ...(req.query || {}), ...(req.body || {}) };
      const caller = normalizePhone(params.ApiPhone || params.phone);
      if (!caller) return sendTts(res, NO_PHONE_TEXT, "9/3");
      if (!adminPhones.includes(caller)) return sendHangup(res, NOT_ADMIN_TEXT);
      if (typeof checkRateLimit === "function" && !checkRateLimit(caller, true)) {
        return sendTts(res, RATE_TEXT, "9/3");
      }

      const round = Math.max(1, highestParamIndex(params, "subsKey"));
      const menu = String(params[`subsKey${round}`] || "").trim();

      if (!menu) return menuRead(res, round);
      if (menu === "0" || menu === "end") return sendTts(res, EXIT_TEXT, "9/3");
      if (menu !== "1" && menu !== "2" && menu !== "3" && menu !== "4") {
        return menuRead(res, round + 1);
      }

      const phoneRaw = params[`subsPhone${round}`];
      if (phoneRaw === undefined || String(phoneRaw).trim() === "") {
        return sendPhoneRead(res, PHONE_TEXT, `subsPhone${round}`);
      }
      const phone = normalizeSubscriberPhone(phoneRaw);
      if (!phone) return menuRead(res, round + 1, INVALID_PHONE_TEXT);

      const confirm = String(params[`subsConfirm${round}`] || "").trim();
      if (!confirm) {
        return sendKeypad(res, confirmText(menu, phone), `subsConfirm${round}`, ["1", "2", "0"]);
      }
      if (confirm !== "1") {
        return menuRead(res, round + 1, CANCELLED_TEXT);
      }

      const last4 = maskPhoneForSpeech(phone);
      if (menu === "1") {
        const existing = await supabase.getSubscriber(phone);
        if (existing && isSubscriberActive(existing)) {
          return menuRead(res, round + 1, `המספר שמסתיים בספרות ${last4} כבר מנוי פעיל${expiryText(existing)}.`);
        }
        // Duration (vm-92): after the number is confirmed once, ask
        // how long the subscription lasts before writing anything.
        // 1 = day, 2 = week, 3 = month, 4 = year, 5 = custom end date
        // in 8 digits (DDMMYYYY), 0 = cancel.
        const duration = String(params[`subsDuration${round}`] || "").trim();
        if (!duration) {
          return sendKeypad(res, DURATION_TEXT, `subsDuration${round}`, ["1", "2", "3", "4", "5", "0"]);
        }
        if (duration === "0" || duration === "end") {
          return menuRead(res, round + 1, CANCELLED_TEXT);
        }
        const unitByKey = { "1": "day", "2": "week", "3": "month", "4": "year" };
        let expiresAt = null;
        if (unitByKey[duration]) {
          expiresAt = addDuration(new Date().toISOString(), unitByKey[duration]);
        } else if (duration === "5") {
          const dateRaw = params[`subsDate${round}`];
          if (dateRaw === undefined || String(dateRaw).trim() === "") {
            return sendDateRead(res, CUSTOM_DATE_TEXT, `subsDate${round}`);
          }
          if (String(dateRaw).trim() === "end") {
            return menuRead(res, round + 1, CANCELLED_TEXT);
          }
          expiresAt = parseCustomExpiryDate(dateRaw);
          if (!expiresAt) {
            return menuRead(res, round + 1, INVALID_DATE_TEXT);
          }
        } else {
          return menuRead(res, round + 1, INVALID_DATE_TEXT);
        }
        const row = await supabase.addSubscriber(phone, { notes: "", source: "phone-admin", expiresAt });
        if (!row) return menuRead(res, round + 1, ERROR_TEXT);
        return menuRead(res, round + 1, `המספר שמסתיים בספרות ${last4} נוסף כמנוי פעיל${expiryText(row)}.`);
      }
      if (menu === "2") {
        const removed = await supabase.removeSubscriber(phone);
        if (!removed) {
          return menuRead(res, round + 1, `המספר שמסתיים בספרות ${last4} אינו מנוי פעיל.`);
        }
        return menuRead(res, round + 1, `המנוי שמסתיים בספרות ${last4} בוטל.`);
      }
      if (menu === "4") {
        const existing = await supabase.getSubscriber(phone);
        if (!existing || existing.status !== "active") {
          return menuRead(res, round + 1, `המספר שמסתיים בספרות ${last4} אינו מנוי פעיל, אי אפשר לחדש אותו. הוסיפו אותו קודם.`);
        }
        if (existing.paymentStatus === "failed" || existing.paymentStatus === "cancelled") {
          return menuRead(res, round + 1, `אי אפשר לחדש את המנוי שמסתיים בספרות ${last4} כי התשלום נכשל או בוטל. עדכנו אמצעי תשלום קודם.`);
        }
        const row = await supabase.renewSubscriber(phone, { source: "phone-renew" });
        if (!row) return menuRead(res, round + 1, ERROR_TEXT);
        return menuRead(res, round + 1, `המנוי שמסתיים בספרות ${last4} חודש לחודש נוסף${expiryText(row)}.`);
      }
      const row = await supabase.getSubscriber(phone);
      if (row && isSubscriberActive(row)) {
        return menuRead(res, round + 1, `המספר שמסתיים בספרות ${last4} הוא מנוי פעיל${expiryText(row)}.`);
      }
      let remainingNote = "";
      if (row) remainingNote = lapsedNote(row);
      try {
        if (typeof supabase.getTrialUsage === "function") {
          const trial = await supabase.getTrialUsage(phone);
          const state = trialState(normalizeTrialRecord(trial), getTrialConfig());
          if (state.exhausted) {
            remainingNote += " הניסיון החינם שלו הסתיים.";
          } else {
            const mins = Math.max(1, Math.round(state.remainingSeconds / 60));
            remainingNote += ` נשארו לו כ${mins === 1 ? "דקה אחת" : `${mins} דקות`} ניסיון חינם.`;
          }
        }
      } catch (_) {
        // Trial note is best-effort only; the status above stands.
      }
      return menuRead(res, round + 1, `המספר שמסתיים בספרות ${last4} אינו מנוי פעיל.${remainingNote}`);
    } catch (err) {
      // Log the failure type only: never log the caller's number or the
      // entered number from the request params.
      console.error("❌ [SubsAdmin]", err instanceof Error ? err.message.slice(0, 200) : "unknown error");
      try {
        return sendTts(res, ERROR_TEXT, "9/3");
      } catch (_) {
        return res.status(500).type("text/plain").send("error");
      }
    }
  }

  return handler;
}

module.exports = { createSubsAdminHandler, MENU_TEXT, PHONE_TEXT, DURATION_TEXT, CUSTOM_DATE_TEXT, INVALID_DATE_TEXT, spacedDigits, confirmText };
