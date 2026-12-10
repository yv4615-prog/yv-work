const test = require("node:test");
const assert = require("node:assert/strict");
const { isConsentWriteAllowed } = require("../src/services/supabase");

test("a pending withdrawal cannot be overwritten by fresh consent or decline", () => {
  assert.equal(isConsentWriteAllowed("withdrawal_pending", "accepted"), false);
  assert.equal(isConsentWriteAllowed("withdrawal_pending", "declined"), false);
  assert.equal(isConsentWriteAllowed("withdrawal_pending", "withdrawal_pending"), true);
  assert.equal(isConsentWriteAllowed("withdrawal_pending", "withdrawn"), true);
});

test("a completed withdrawal can be followed by explicit new consent", () => {
  assert.equal(isConsentWriteAllowed("withdrawn", "accepted"), true);
  assert.equal(isConsentWriteAllowed("declined", "accepted"), true);
  assert.equal(isConsentWriteAllowed(null, "accepted"), true);
  assert.equal(isConsentWriteAllowed("accepted", "invalid"), false);
});
