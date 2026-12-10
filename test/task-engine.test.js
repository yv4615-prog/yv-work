"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { parseHebrewDateTime, parseTaskRequest, localIsraelToUtc } = require("../src/utils/task-engine");

test("parses tomorrow in Israel timezone", () => {
  const now = new Date("2026-12-07T12:00:00.000Z");
  const parsed = parseHebrewDateTime("תזכיר לי מחר בשעה 10 בבוקר", now);
  assert.equal(parsed.local.year, 2026);
  assert.equal(parsed.local.month, 12);
  assert.equal(parsed.local.day, 8);
  assert.equal(parsed.local.hour, 10);
  assert.equal(parsed.dueAt, "2026-12-08T08:00:00.000Z");
});
test("parses next Thursday and defaults to 09:00", () => {
  const now = new Date("2026-12-07T12:00:00.000Z");
  const parsed = parseHebrewDateTime("ביום חמישי", now);
  assert.equal(parsed.local.day, 10);
  assert.equal(parsed.local.hour, 9);
});
test("parses relative weeks", () => {
  const parsed = parseHebrewDateTime("בעוד שבועיים", new Date("2026-12-07T12:00:00Z"));
  assert.equal(parsed.local.day, 21);
});
test("parses relative days and months after Hebrew final-letter normalization", () => {
  const now = new Date("2026-12-07T12:00:00Z");
  assert.equal(parseHebrewDateTime("בעוד 3 ימים", now).local.day, 10);
  assert.equal(parseHebrewDateTime("בעוד 3 חודשים", now).local.month, 3);
  assert.equal(parseHebrewDateTime("בעוד חודשיים", now).local.month, 2);
});
test("parses Sunday after Hebrew final-letter normalization", () => {
  const parsed = parseHebrewDateTime("ביום ראשון", new Date("2026-12-07T12:00:00Z"));
  assert.equal(parsed.local.day, 13);
});
test("rejects impossible calendar dates instead of rolling them into another month", () => {
  const parsed = parseHebrewDateTime("תזכיר לי ב 31/02/2027", new Date("2026-12-07T12:00:00Z"));
  assert.equal(parsed.needsDate, true);
});
test("does not invent a date when none was spoken", () => {
  const parsed = parseHebrewDateTime("תזכיר לי לבדוק את האתר", new Date("2026-12-07T12:00:00Z"));
  assert.equal(parsed.needsDate, true);
  assert.equal(parsed.dueAt, null);
});
test("extracts task title and date", () => {
  const parsed = parseTaskRequest("תזכיר לי ביום חמישי לבדוק אם סיימתי את האתר", new Date("2026-12-07T12:00:00Z"));
  assert.equal(parsed.title, "לבדוק אם סיימתי את האתר");
  assert.ok(parsed.dueAt);
});
test("rejects invalid clock time", () => {
  const parsed = parseHebrewDateTime("מחר בשעה 29:90", new Date("2026-12-07T12:00:00Z"));
  assert.equal(parsed.invalidTime, true);
});
test("converts Israel local time correctly", () => {
  assert.equal(localIsraelToUtc({ year: 2026, month: 12, day: 8, hour: 9 }).toISOString(), "2026-12-08T07:00:00.000Z");
});
