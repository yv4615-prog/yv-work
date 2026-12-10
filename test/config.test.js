const test = require("node:test");
const assert = require("node:assert/strict");
const config = require("../src/config");

test("configuration exports the expected Hebrew conversation triggers", () => {
  for (const key of [
    "personaTriggers",
    "nameTriggers",
    "changeNameTriggers",
    "cityTriggers",
    "changeCityTriggers",
    "adminLoginTriggers",
    "adminLogoutTriggers",
    "searchKeywords",
    "searchContextTriggers",
    "resetTriggers",
    "selfDeleteTriggers",
    "blockedKeywords"
  ]) {
    assert.ok(Array.isArray(config[key]), `${key} must be an array`);
    assert.ok(config[key].length > 0, `${key} must not be empty`);
  }
});

test("sensitive-action triggers are normalized strings", () => {
  for (const key of [
    "resetTriggers",
    "profileTriggers",
    "selfDeleteTriggers",
    "practiceStartTriggers",
    "practiceStopTriggers",
    "progressTriggers",
    "weatherTriggers",
    "trafficTriggers",
    "summaryTriggers",
    "deepDetailsTriggers",
    "switchToEnglishTriggers",
    "switchToHebrewTriggers",
    "blockedKeywords"
  ]) {
    assert.ok(config[key].every(value => typeof value === "string" && value.length > 0), key);
  }
});

test("blocked-user response and warning generator remain available", () => {
  assert.equal(typeof config.bannedUserResponse, "string");
  assert.equal(typeof config.getWarningMessage, "function");
  assert.match(config.getWarningMessage(1), /אזהרה/);
  assert.match(config.getWarningMessage(2), /אזהרה/);
  assert.match(config.getWarningMessage(3), /נחסם/);
});
