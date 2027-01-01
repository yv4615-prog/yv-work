"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { TOOL_DECLARATIONS, hasExplicitIntent, createActionExecutor } = require("../src/services/action-mode");

test("Action Mode exposes only the fixed allow-list", () => {
  assert.deepEqual(TOOL_DECLARATIONS.map((tool) => tool.name), [
    "web_search", "transfer_to_extension", "get_new_songs", "remember_user_info", "get_user_memory", "list_user_tasks", "create_user_task", "complete_user_task"
  ]);
});

test("transfer_to_extension returns the transfer marker for news and songs only", async () => {
  const executor = createActionExecutor({ supabase: {} });
  assert.deepEqual(await executor.execute("transfer_to_extension", { extension: "2", reason: "רוצה חדשות" },
    { phone: "972500000000", userText: "תעביר אותי לחדשות" }),
    { ok: true, transfer: { extension: "2" } });
  assert.deepEqual(await executor.execute("transfer_to_extension", { extension: "3", reason: "רוצה להוריד שיר" },
    { phone: "972500000000", userText: "תוריד לי שיר" }),
    { ok: true, transfer: { extension: "3" } });
  assert.deepEqual(await executor.execute("transfer_to_extension", { extension: "5" },
    { phone: "972500000000", userText: "תעביר אותי" }),
    { ok: false, error: "invalid_transfer_target" });
  assert.deepEqual(await executor.execute("transfer_to_extension", { extension: "2" },
    { phone: "", userText: "תעביר אותי לחדשות" }),
    { ok: false, error: "missing_caller" });
});

const NEW_SONGS_LIBRARY = JSON.stringify({ library: [
  { id: "a1", title: "אברהם פריד — קה אכסוף", channel: "אברהם פריד", addedAt: "2027-01-01T08:00:00.000Z" },
  { id: "a2", title: "מוטי שטיינמץ — הכל חפצים", channel: "מוטי שטיינמץ", addedAt: "2026-12-31T08:00:00.000Z" },
  { id: "a3", title: "יעקב שוואקי — קיווינו", channel: "יעקב שוואקי", addedAt: "2026-12-30T08:00:00.000Z", approvedFor: ["972501234567"] },
  { id: "a4", title: "", addedAt: "2027-01-01T09:00:00.000Z" },
  { id: "a5", title: "בני פרידמן — פרילאך", channel: "בני פרידמן", addedAt: "2026-12-29T08:00:00.000Z" }
] });

test("get_new_songs returns newest first and hides private songs from other callers", async () => {
  const executor = createActionExecutor({ supabase: {}, fetchNewSongsLibrary: async () => NEW_SONGS_LIBRARY });
  const result = await executor.execute("get_new_songs", { count: 5 },
    { phone: "972599999999", userText: "מה השירים החדשים?" });
  assert.equal(result.ok, true);
  // a3 is private to another number, a4 has no title: both hidden.
  assert.deepEqual(result.songs.map((s) => s.title), [
    "אברהם פריד — קה אכסוף", "מוטי שטיינמץ — הכל חפצים", "בני פרידמן — פרילאך"
  ]);
  assert.equal(result.songs[0].singer, "אברהם פריד");
});

test("get_new_songs shows a private song to its own requester, under any prefix", async () => {
  const executor = createActionExecutor({ supabase: {}, fetchNewSongsLibrary: async () => NEW_SONGS_LIBRARY });
  const by972 = await executor.execute("get_new_songs", { count: 5 },
    { phone: "972501234567", userText: "מה השירים החדשים?" });
  assert.ok(by972.songs.some((s) => s.title.includes("קיווינו")));
  const by0 = await executor.execute("get_new_songs", { count: 5 },
    { phone: "0501234567", userText: "מה השירים החדשים?" });
  assert.ok(by0.songs.some((s) => s.title.includes("קיווינו")));
});

test("get_new_songs fails honestly when the library is unreachable", async () => {
  const noFetch = createActionExecutor({ supabase: {} });
  assert.deepEqual(await noFetch.execute("get_new_songs", {},
    { phone: "972500000000", userText: "מה השירים החדשים?" }),
    { ok: false, error: "new_songs_unavailable" });
  const badJson = createActionExecutor({ supabase: {}, fetchNewSongsLibrary: async () => "not json{{" });
  assert.deepEqual(await badJson.execute("get_new_songs", {},
    { phone: "972500000000", userText: "מה השירים החדשים?" }),
    { ok: false, error: "new_songs_unavailable" });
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
