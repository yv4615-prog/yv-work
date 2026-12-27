"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { splitAiBudget } = require("../src/utils/model-routing");

// Regression test for the 2026-12-25 Oracle fault: gemini-3.5-flash hung via
// Interactions and burned the whole 22s AI budget, so the lite fallback was
// never tried and the caller heard "temporary fault".
test("splitAiBudget reserves the fallback slice from a full budget", () => {
  assert.deepEqual(splitAiBudget({ totalMs: 22000, reserveMs: 8000 }), { primaryMs: 14000, fallbackMs: 8000 });
});

test("splitAiBudget keeps a minimum primary slice when the budget is small", () => {
  assert.deepEqual(splitAiBudget({ totalMs: 5000, reserveMs: 8000 }), { primaryMs: 1500, fallbackMs: 3500 });
});

test("splitAiBudget reserves nothing when the budget is already tiny", () => {
  assert.deepEqual(splitAiBudget({ totalMs: 1000, reserveMs: 8000 }), { primaryMs: 1000, fallbackMs: 0 });
  assert.deepEqual(splitAiBudget({ totalMs: 0, reserveMs: 8000 }), { primaryMs: 0, fallbackMs: 0 });
});

test("splitAiBudget honours a custom reserve", () => {
  assert.deepEqual(splitAiBudget({ totalMs: 22000, reserveMs: 5000 }), { primaryMs: 17000, fallbackMs: 5000 });
});
