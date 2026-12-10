const crypto = require("node:crypto");

function normalizePhone(value) {
  let digits = String(value || "").replace(/\D/g, "");
  if (digits.startsWith("972")) digits = "0" + digits.slice(3);
  return digits.length >= 9 && digits.length <= 15 ? digits : "";
}

function safeEqualSecret(expected, supplied) {
  if (typeof expected !== "string" || typeof supplied !== "string" || !expected || !supplied) {
    return false;
  }
  const expectedBuffer = Buffer.from(expected);
  const suppliedBuffer = Buffer.from(supplied);
  return expectedBuffer.length === suppliedBuffer.length &&
    crypto.timingSafeEqual(expectedBuffer, suppliedBuffer);
}

function safeErrorMeta(error) {
  const stackLine = typeof error?.stack === "string"
    ? error.stack.split("\n").slice(1).find((line) => /\bat\s/.test(line)) || ""
    : "";
  const location = stackLine.match(/(?:[\w.-]+\.js:\d+:\d+|node:internal[^)]*)/i)?.[0] || null;
  const meta = {
    status: Number.isInteger(error?.response?.status) ? error.response.status : null,
    code: typeof error?.code === "string" ? error.code.slice(0, 40) : null
  };
  if (typeof error?.name === "string") meta.name = error.name.slice(0, 40);
  if (location) meta.location = location;
  return meta;
}

function isWebhookAuthorized(expectedSecret, headerSecret, querySecret, allowQuerySecret = true) {
  if (typeof headerSecret === "string" && headerSecret.length > 0) {
    return safeEqualSecret(expectedSecret, headerSecret);
  }
  if (!allowQuerySecret || typeof querySecret !== "string") return false;
  return safeEqualSecret(expectedSecret, querySecret);
}

module.exports = { normalizePhone, safeEqualSecret, safeErrorMeta, isWebhookAuthorized };
