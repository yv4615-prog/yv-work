"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { TOOL_DECLARATIONS, hasExplicitIntent, createActionExecutor } = require("../src/services/action-mode");

test("Action Mode exposes only the fixed allow-list", () => {
  assert.deepEqual(TOOL_DECLARATIONS.map((tool) => tool.name), [
    "web_search", "remember_user_info", "get_user_memory", "list_user_tasks", "create_user_task", "complete_user_task"
  ]);
});

test("web_search accepts a bare search request without a topic", () => {
  assert.equal(hasExplicitIntent("web_search", "תחפש לי"), true);
  assert.equal(hasExplicitIntent("web_search", "חפש לי"), true);
  assert.equal(hasExplicitIntent("web_search", "תחפש"), true);
  assert.equal(hasExplicitIntent("web_search", "תחפש לי באינטרנט"), true);
  assert.equal(hasExplicitIntent("web_search", "תחפש באינטרנט את המחיר"), true);
  // A bare request with an object is not a bare request: "find me a song"
  // is a song request, and "search for me the price" without "online" is not
  // an explicit online request.
  assert.equal(hasExplicitIntent("web_search", "חפש לי שיר"), false);
  assert.equal(hasExplicitIntent("web_search", "תחפש לי את המחיר של הדלק"), false);
  assert.equal(hasExplicitIntent("web_search", "חפש את המפתח שלי"), false);
  assert.equal(hasExplicitIntent("web_search", "מה השעה עכשיו"), false);
});

test("executor allows web_search in search mode without a fresh explicit phrase", async () => {
  const calls = [];
  const executor = createActionExecutor({ searchWeb: async (q) => { calls.push(q); return [{ title: "t", url: "u", content: "c" }]; }, supabase: {} });
  const blocked = await executor.execute("web_search", { query: "מחיר הדלק" }, { phone: "972500000000", userText: "ומה עם סולר" });
  assert.deepEqual(blocked, { ok: false, error: "explicit_user_intent_required" });
  const allowed = await executor.execute("web_search", { query: "מחיר הדלק" }, { phone: "972500000000", userText: "ומה עם סולר", searchMode: true });
  assert.equal(allowed.ok, true);
  assert.deepEqual(calls, ["מחיר הדלק"]);
});

test("write tools require explicit intent in the original utterance", () => {
  assert.equal(hasExplicitIntent("remember_user_info", "תזכור שאני אוהב תשובות קצרות"), true);
  assert.equal(hasExplicitIntent("remember_user_info", "אני אוהב תשובות קצרות"), false);
  assert.equal(hasExplicitIntent("create_user_task", "תוסיף לי משימה להתקשר מחר"), true);
  assert.equal(hasExplicitIntent("create_user_task", "אני צריך להתקשר מחר"), false);
  assert.equal(hasExplicitIntent("complete_user_task", "סיימתי את המשימה להכין מסמך"), true);
});

test("executor rejects missing caller and unapproved writes", async () => {
  const calls = [];
  const executor = createActionExecutor({ supabase: {
    saveMemoryFact: async (...args) => { calls.push(args); return true; }
  } });
  assert.deepEqual(await executor.execute("remember_user_info", {
    category: "personal", key: "favorite_color", value: "כחול"
  }, { phone: "123", userText: "אני אוהב כחול" }), { ok: false, error: "explicit_user_intent_required" });
  assert.deepEqual(await executor.execute("remember_user_info", {
    category: "personal", key: "favorite_color", value: "כחול"
  }, { phone: "", userText: "תזכור שאני אוהב כחול" }), { ok: false, error: "missing_caller" });
  assert.equal(calls.length, 0);
});

test("memory writes are scoped to the caller and validate fields", async () => {
  const calls = [];
  const executor = createActionExecutor({ supabase: {
    saveMemoryFact: async (...args) => { calls.push(args); return true; }
  } });
  const result = await executor.execute("remember_user_info", {
    category: "personal", key: "favorite_color", value: "כחול"
  }, { phone: "972500000000", userText: "תזכור שאני אוהב כחול" });
  assert.deepEqual(result, { ok: true, saved: true });
  assert.deepEqual(calls, [["972500000000", "personal", "favorite_color", "כחול"]]);
  const invalid = await executor.execute("remember_user_info", {
    category: "admin", key: "x;drop", value: "bad"
  }, { phone: "972500000000", userText: "תזכור את זה" });
  assert.deepEqual(invalid, { ok: false, error: "invalid_memory_input" });
});
