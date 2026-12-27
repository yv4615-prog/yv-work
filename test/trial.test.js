"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  getTrialConfig, normalizeTrialRecord, trialState, turnDeltaSeconds,
  welcomeMessage, warningMessage, endMessage, paymentRepeatMessage,
  subscriberExpiredNotice, expiredEndMessage, isTrialLockedExt,
  lockedMessage
} = require("../src/utils/trial");
const { createAudioService } = require("../src/services/media");
const { sanitizeYemotText } = require("../src/utils/yemot-text");

test("trial config defaults: 10 minutes, warning at 2, 18 NIS", () => {
  const config = getTrialConfig({});
  assert.equal(config.enabled, true);
  assert.equal(config.limitSeconds, 600);
  assert.equal(config.warningSeconds, 120);
  assert.equal(config.priceNis, 18);
});

test("trial config is configurable via env", () => {
  const config = getTrialConfig({
    TRIAL_MINUTES: "5",
    TRIAL_WARNING_MINUTES: "1",
    TRIAL_PRICE_NIS: "20",
    TRIAL_PAYMENT_INSTRUCTIONS: "שלם בקישור",
    TRIAL_EXEMPT_PHONES: "0501234567,+972521234567",
    TRIAL_ENABLED: "true"
  });
  assert.equal(config.limitSeconds, 300);
  assert.equal(config.warningSeconds, 60);
  assert.equal(config.priceNis, 20);
  assert.equal(config.paymentInstructions, "שלם בקישור");
  assert.ok(config.exemptPhones.has("0501234567"));
  assert.ok(config.exemptPhones.has("0521234567"));
  assert.equal(getTrialConfig({ TRIAL_ENABLED: "false" }).enabled, false);
});

test("trialState: fresh caller has full trial, no warning", () => {
  const config = getTrialConfig({});
  const state = trialState(normalizeTrialRecord(null), config);
  assert.equal(state.remainingSeconds, 600);
  assert.equal(state.exhausted, false);
  assert.equal(state.warningDue, false);
});

test("trialState: warning due at 2 minutes left, only once", () => {
  const config = getTrialConfig({});
  const record = normalizeTrialRecord({ usedSeconds: 480 });
  assert.equal(trialState(record, config).warningDue, true);
  record.warned = true;
  assert.equal(trialState(record, config).warningDue, false);
});

test("trialState: exhausted at 10 minutes, subscriber never exhausted", () => {
  const config = getTrialConfig({});
  assert.equal(trialState(normalizeTrialRecord({ usedSeconds: 600 }), config).exhausted, true);
  assert.equal(trialState(normalizeTrialRecord({ usedSeconds: 900 }), config).exhausted, true);
  assert.equal(
    trialState(normalizeTrialRecord({ usedSeconds: 900, subscribed: true }), config).exhausted,
    false
  );
});

test("turnDeltaSeconds caps long gaps and ignores negatives", () => {
  assert.equal(turnDeltaSeconds(1000, 61000), 60);
  assert.equal(turnDeltaSeconds(1000, 1000 + 60 * 60 * 1000), 240);
  assert.equal(turnDeltaSeconds(61000, 1000), 0);
  assert.equal(turnDeltaSeconds(null, 1000), 0);
});

test("messages mention minutes, price and key options (cash only, no card key)", () => {
  const config = getTrialConfig({});
  assert.match(welcomeMessage(config), /10 דקות ניסיון חינם/);
  assert.match(welcomeMessage(config), /18 שקלים/);
  assert.match(warningMessage(config), /2 דקות/);
  assert.match(endMessage(config), /יום הטעימה/);
  assert.match(endMessage(config), /18 שקלים לחודש/);
  assert.match(endMessage(config), /מזומן/);
  assert.doesNotMatch(endMessage(config), /הקישו 1/);
  assert.doesNotMatch(endMessage(config), /כרטיס אשראי/);
  assert.match(endMessage(config), /הקישו 2/);
  assert.match(endMessage(config), /הקישו 0/);
  assert.match(paymentRepeatMessage(config), /18 שקלים לחודש/);
  assert.match(paymentRepeatMessage(config), /מזומן/);
  assert.doesNotMatch(paymentRepeatMessage(config), /הקישו 1/);
});

function fakeRes() {
  return {
    headers: {},
    body: null,
    set(name, value) { this.headers[name] = value; },
    send(body) { this.body = body; return this; }
  };
}

test("keypad response uses fresh var, allowed digits and none value", () => {
  const svc = createAudioService({
    axios: {}, ffmpeg: {}, workDir: "/tmp",
    sanitizeYemotText, safeErrorMeta: () => ({})
  });
  const res = fakeRes();
  svc.sendYemotKeypadResponse(res, "הקש 1 להוראות", "trialKey3", ["1", "0"], 20, "end");
  assert.match(res.body, /^read=t-.*=trialKey3,,1,1,20,No,no,no,,1\.0,,Ok,end$/);
});

test("hangup response speaks then ends the call", () => {
  const svc = createAudioService({
    axios: {}, ffmpeg: {}, workDir: "/tmp",
    sanitizeYemotText, safeErrorMeta: () => ({})
  });
  const res = fakeRes();
  svc.sendYemotHangupResponse(res, "תודה ולהתראות");
  assert.match(res.body, /^id_list_message=t-.*&go_to_folder=hangup$/);
});

test("lapsed subscriber hears why the subscription ended, and the right end message", () => {
  const config = { priceNis: 18, minutes: 10, paymentInstructions: "פנו למנהל" };
  assert.match(subscriberExpiredNotice(config, "payment_failed"), /התשלום החודשי.*לא ירד/);
  assert.match(subscriberExpiredNotice(config, "expired"), /תקופת המנוי שלך הסתיימה/);
  assert.match(subscriberExpiredNotice(config, "removed"), /המנוי שלך הוסר/);
  assert.match(expiredEndMessage(config, "payment_failed"), /התשלום החודשי.*לא ירד/);
  assert.match(expiredEndMessage(config, "payment_failed"), /לחידוש|לחדש את המנוי/);
  assert.match(expiredEndMessage(config, "expired"), /תקופת המנוי הסתיימה/);
  assert.match(expiredEndMessage(config, "cancelled"), /המנוי בוטל/);
  assert.match(expiredEndMessage(config, "removed"), /המנוי הוסר/);
  assert.match(expiredEndMessage(config, "removed"), /לחידוש|לחדש את המנוי/);
});

test("trial: songs (3), podcasts (4) and info (5) are locked in trial", () => {
  assert.equal(isTrialLockedExt("3"), true);
  assert.equal(isTrialLockedExt("4"), true);
  assert.equal(isTrialLockedExt("5"), true);
  for (const ext of ["1", "2", "root", "", null, undefined, "5/6", "5/7", "0"]) {
    assert.equal(isTrialLockedExt(ext), false, `ext ${ext} must be open`);
  }
});

test("lockedMessage names the extension, price 18 cash, keys 2/0, no card key", () => {
  const config = getTrialConfig({});
  const songs = lockedMessage(config, "3");
  assert.match(songs, /השירים פתוחים למנויים בלבד/);
  assert.match(songs, /18 שקלים לחודש/);
  assert.match(songs, /מזומן/);
  assert.match(songs, /להאזנה חוזרת הקישו 2/);
  assert.match(songs, /לחזרה לתפריט הראשי הקישו 0/);
  assert.doesNotMatch(songs, /הקישו 1/);
  assert.doesNotMatch(songs, /כרטיס אשראי/);
  assert.doesNotMatch(songs, /יום הטעימה/);
  const pods = lockedMessage(config, "4");
  assert.match(pods, /הפודקאסטים פתוחים למנויים בלבד/);
  assert.match(pods, /18 שקלים לחודש/);
  const info = lockedMessage(config, "5");
  assert.match(info, /המידע פתוח למנויים בלבד/);
  assert.match(info, /18 שקלים לחודש/);
  const other = lockedMessage(config, "9");
  assert.match(other, /השלוחה הזו פתוחה למנויים בלבד/);
});

test("voice: rate-limited caller who exhausted the trial still hears the payment message first", () => {
  const fs = require("fs");
  const path = require("path");
  const src = fs.readFileSync(path.join(__dirname, "../src/routes/voice.js"), "utf8");
  const rateLimitAt = src.indexOf("if (!checkRateLimit(userPhone, isAdminUser))");
  assert.ok(rateLimitAt >= 0, "rate-limit branch exists");
  // Anchor on the return statement, not the message text: the comment
  // above it quotes the same message.
  const rateLimitMsgAt = src.indexOf(
    'return sendYemotTtsResponse(res, "חרגת ממספר הפניות המותר"',
    rateLimitAt);
  assert.ok(rateLimitMsgAt > rateLimitAt, "rate-limit return exists");
  // Between the rate-limit check and its message, an exhausted trial
  // must return the trial-end keypad: a blocked caller re-entering
  // fast (10 turns/minute) must never hear the rate-limit message
  // instead of the trial-end message.
  const branch = src.slice(rateLimitAt, rateLimitMsgAt);
  assert.match(branch, /trialState\(/);
  assert.match(branch, /\.exhausted/);
  assert.match(branch, /sendYemotKeypadResponse/);
  assert.match(branch, /trialKey/);
});
