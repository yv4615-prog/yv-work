"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { isExplicitAffirmativeConfirmation } = require("../src/utils/confirmation");

test("destructive confirmation accepts clear affirmative Hebrew and English", () => {
  for (const phrase of ["אשר", "אישור", "כן", "כן אני מאשר", "אני מאשרת", "בהחלט", "yes", "confirm"]) {
    assert.equal(isExplicitAffirmativeConfirmation(phrase), true, phrase);
  }
});

test("destructive confirmation rejects negation even when an affirmative token appears", () => {
  for (const phrase of ["לא מאשר", "לא אשר", "לא, אשר", "אני לא מאשר", "אל תאשר", "בטל, כן"]) {
    assert.equal(isExplicitAffirmativeConfirmation(phrase), false, phrase);
  }
});

test("destructive confirmation rejects ambiguous or unrelated speech", () => {
  for (const phrase of ["אולי אשר", "אני חושב שכן", "תמחק את זה", "", "לא הבנתי"]) {
    assert.equal(isExplicitAffirmativeConfirmation(phrase), false, phrase);
  }
});

test("negated destructive commands are detected before the command phrase", () => {
  const { hasNegationBeforePhrase } = require("../src/utils/confirmation");
  for (const [utterance, phrase] of [
    ["אל תמחק את כל הנתונים שלי", "מחק את כל הנתונים שלי"],
    ["אני מבקש שלא תמחק זיכרון", "מחק זיכרון"],
    ["לא לחסום את המספר הזה", "חסום"],
    ["אל תבטל חסימה", "בטל חסימה"]
  ]) {
    assert.equal(hasNegationBeforePhrase(utterance, [phrase]), true, utterance);
  }
  assert.equal(hasNegationBeforePhrase("מחק זיכרון", ["מחק זיכרון"]), false);
  assert.equal(hasNegationBeforePhrase("בטל חסימה", ["בטל חסימה"]), false);
});
