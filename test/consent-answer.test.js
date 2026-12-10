const test = require("node:test");
const assert = require("node:assert/strict");
const { parseConsentAnswer } = require("../src/utils/consent");

test("clear Hebrew and English affirmative answers are accepted", () => {
  for (const answer of ["כן", "כנ", "בטח", "אני מאשר", "מסכים", "yes", "okay"]) {
    assert.equal(parseConsentAnswer(answer), "yes", answer);
  }
});

test("clear negative answers are declined", () => {
  for (const answer of ["לא", "ולא", "אל", "מסרב", "no", "nope", "לא בטוח"]) {
    assert.equal(parseConsentAnswer(answer), "no", answer);
  }
});

test("a single Hebrew kaf or ordinary words cannot grant consent", () => {
  for (const answer of ["כ", "כמו", "ככה", "אולי", "בטוח", "אשר", "האדם אשר דיבר", ""]) {
    assert.equal(parseConsentAnswer(answer), null, answer);
  }
});

test("mixed yes and no answers remain ambiguous", () => {
  assert.equal(parseConsentAnswer("כן ולא"), null);
  assert.equal(parseConsentAnswer("כן ולא"), null);
  assert.equal(parseConsentAnswer("לא מסכים"), null);
});

test("conjunction-prefixed negation is not mistaken for an affirmative", () => {
  assert.equal(parseConsentAnswer("כן ולא"), null);
  assert.equal(parseConsentAnswer("כן, ולא"), null);
});
