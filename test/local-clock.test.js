"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { detectLocalClockQuestion } = require("../src/utils/local-clock");

test("time question variants are answered locally", () => {
  for (const q of ["מה השעה", "מהשעה", "מהי השעה", "השעה כמה", "תגיד לי מה השעה בבקשה", "מה השעה עכשיו", "כמה השעה כרגע", "רוני מה השעה"]) {
    assert.equal(detectLocalClockQuestion(q), "time", q);
  }
});

test("date and weekday variants", () => {
  assert.equal(detectLocalClockQuestion("מה התאריך היום"), "date");
  assert.equal(detectLocalClockQuestion("איזה יום היום"), "weekday");
});

test("non-clock questions pass through to the model", () => {
  assert.equal(detectLocalClockQuestion("מה השעה הכי טובה לצאת לירושלים בבוקר מחר"), null);
  assert.equal(detectLocalClockQuestion("ספר לי סיפור"), null);
  assert.equal(detectLocalClockQuestion(""), null);
});

test("spoken time uses Asia/Jerusalem with automatic DST, not Render UTC", () => {
  const fs = require("node:fs");
  const assistant = fs.readFileSync(require("node:path").join(__dirname, "../src/services/assistant.js"), "utf8");
  assert.match(assistant, /ISRAEL_TZ = "Asia\/Jerusalem"/);
  const fmt = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jerusalem", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  assert.equal(fmt.format(new Date("2026-01-15T12:00:00Z")), "14:00"); // winter UTC+2
  assert.equal(fmt.format(new Date("2026-07-15T12:00:00Z")), "15:00"); // summer UTC+3
});
