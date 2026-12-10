const test = require("node:test");
const assert = require("node:assert/strict");
const { resolveConsentAction } = require("../src/utils/consent");

test("explicit yes is accepted even after pending state expires or server restarts", () => {
  assert.equal(resolveConsentAction({ consentStatus: null, decision: "yes", pending: false }), "accept");
  assert.equal(resolveConsentAction({ consentStatus: null, decision: "yes", pending: true }), "accept");
});

test("explicit no is handled even without pending in-memory state", () => {
  assert.equal(resolveConsentAction({ consentStatus: null, decision: "no", pending: false }), "decline");
});

test("ambiguous answer prompts once, then asks for clarification", () => {
  assert.equal(resolveConsentAction({ consentStatus: null, decision: null, pending: false }), "ask");
  assert.equal(resolveConsentAction({ consentStatus: null, decision: null, pending: true }), "clarify");
});

test("accepted and pending withdrawal states take precedence", () => {
  assert.equal(resolveConsentAction({ consentStatus: "accepted", decision: "no", pending: true }), "continue");
  assert.equal(resolveConsentAction({ consentStatus: "withdrawal_pending", decision: "yes", pending: true }), "recover_withdrawal");
});
