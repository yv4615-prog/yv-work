const test = require("node:test");
const assert = require("node:assert/strict");
const { sanitizeYemotText } = require("../src/utils/yemot-text");

test("sanitizeYemotText removes characters that can break Yemot commands", () => {
  const dirty = "שלום, {עולם} [בדיקה] a=b&c=d / (x) \"q\" 'r' ok.";
  const clean = sanitizeYemotText(dirty);
  for (const ch of [",", "{", "}", "[", "]", "=", "&", "/", "(", ")", '"', "'", "."]) {
    assert.equal(clean.includes(ch), false, `character ${ch} must be removed`);
  }
  assert.ok(clean.includes("שלום"));
  assert.ok(clean.includes("עולם"));
});

test("sanitizeYemotText collapses whitespace and newlines", () => {
  assert.equal(sanitizeYemotText("  שלום \n\n  עולם\r\nטוב  "), "שלום עולם טוב");
});

test("sanitizeYemotText applies an optional length limit", () => {
  assert.equal(sanitizeYemotText("אבגדהוזחטי", 5), "אבגדה");
  assert.equal(sanitizeYemotText("abc def ghi", 4), "abc");
});

test("sanitizeYemotText never speaks the old creator identity", () => {
  assert.equal(sanitizeYemotText("נוצרתי על ידי אבי המזרחי כדי לעזור לך"), "נוצרתי על ידי yv ai כדי לעזור לך");
  assert.equal(sanitizeYemotText("נוצרתי על ידי אב המזרחי"), "נוצרתי על ידי yv ai");
});

test("sanitizeYemotText tolerates empty and non-string input", () => {
  assert.equal(sanitizeYemotText(null), "");
  assert.equal(sanitizeYemotText(undefined), "");
  assert.equal(sanitizeYemotText(12345), "12345");
});
