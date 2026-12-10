"use strict";

function extractLastFourDigits(value) {
  const digits = String(value || "").replace(/\D/g, "");
  return digits.length >= 4 ? digits.slice(-4) : null;
}

module.exports = { extractLastFourDigits };
