"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { extractLastFourDigits } = require("../src/utils/admin-followup");

test("extracts the last four digits from a complete spoken or numeric value", () => {
  assert.equal(extractLastFourDigits("1234"), "1234");
  assert.equal(extractLastFourDigits("מספר 0554022115"), "2115");
  assert.equal(extractLastFourDigits("אחת שתיים שלוש ארבע"), "1234");
  assert.equal(extractLastFourDigits("אפס חמש חמש ארבע אפס שתיים שתיים אחת אחת חמש"), "2115");
  assert.equal(extractLastFourDigits("מספר 123 ארבע חמש"), "2345");
});

test("does not accept fewer than four digits", () => {
  assert.equal(extractLastFourDigits("123"), null);
  assert.equal(extractLastFourDigits("ארבע ספרות"), null);
  assert.equal(extractLastFourDigits(""), null);
});
