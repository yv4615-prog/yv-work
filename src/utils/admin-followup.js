"use strict";

const SPOKEN_DIGITS = new Map([
  ["אפס", "0"],
  ["אחד", "1"], ["אחת", "1"],
  ["שניים", "2"], ["שנים", "2"], ["שני", "2"], ["שתיים", "2"], ["שתים", "2"],
  ["שלוש", "3"], ["שלושה", "3"],
  ["ארבע", "4"], ["ארבעה", "4"],
  ["חמש", "5"], ["חמישה", "5"],
  ["שש", "6"], ["שישה", "6"],
  ["שבע", "7"], ["שבעה", "7"],
  ["שמונה", "8"],
  ["תשע", "9"], ["תשעה", "9"]
]);

function extractLastFourDigits(value) {
  const tokens = String(value || "").match(/[0-9]+|[\u0590-\u05FF]+/g) || [];
  const digits = tokens.map((token) => {
    if (/^[0-9]+$/.test(token)) return token;
    return SPOKEN_DIGITS.get(token) || "";
  }).join("");
  return digits.length >= 4 ? digits.slice(-4) : null;
}

module.exports = { extractLastFourDigits };
