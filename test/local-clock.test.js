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
