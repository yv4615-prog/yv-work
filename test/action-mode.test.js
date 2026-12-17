"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { TOOL_DECLARATIONS, hasExplicitIntent, createActionExecutor } = require("../src/services/action-mode");

test("Action Mode exposes semantic tools, including task lifecycle operations", () => {
  assert.deepEqual(TOOL_DECLARATIONS.map((tool) => tool.name), [
    "web_search", "remember_user_info", "get_user_memory", "list_user_tasks",
    "create_user_task", "complete_user_task", "cancel_user_task", "reschedule_user_task"
  ]);
});

test("model authorization alone cannot trigger personal writes without matching user intent", () => {
  assert.equal(hasExplicitIntent("create_user_task", "מה דעתך על המשימות שלי?", true), false);
  assert.equal(hasExplicitIntent("create_user_task", "לא תוסיף לי משימה", true), false);
  assert.equal(hasExplicitIntent("remember_user_info", "אני אוהב קפה", true), false);
  assert.equal(hasExplicitIntent("remember_user_info", "תזכור שאני אוהב קפה", true), true);
  assert.equal(hasExplicitIntent("create_user_task", "אפשר שתכניס לי את זה לרשימת הדברים לטיפול", true), true);
});

test("intent authorization comes from a semantic model tool call, not trigger words", () => {
  assert.equal(hasExplicitIntent("create_user_task", "אפשר שתכניס לי את זה לרשימת הדברים לטיפול", true), true);
  assert.equal(hasExplicitIntent("create_user_task", "תוסיף לי משימה", false), false);
  assert.equal(hasExplicitIntent("create_user_task", "", true), false);
});

test("executor rejects calls without model authorization or caller identity", async () => {
  const calls = [];
  const executor = createActionExecutor({ supabase: {
    createUserTask: async (...args) => { calls.push(args); return { id: "1", title: args[1] }; }
  } });
  assert.deepEqual(await executor.execute("create_user_task", { title: "להתקשר לבנק", due_at: "" }, {
    phone: "123", userText: "אפשר שתכניס לי את זה לרשימת הדברים לטיפול"
  }), { ok: false, error: "semantic_intent_required" });
  assert.deepEqual(await executor.execute("create_user_task", { title: "להתקשר לבנק", due_at: "" }, {
    phone: "", userText: "אפשר שתכניס לי את זה לרשימת הדברים לטיפול", modelAuthorized: true
  }), { ok: false, error: "missing_caller" });
  assert.equal(calls.length, 0);
});

test("task is persisted only after a model-selected semantic create action", async () => {
  const calls = [];
  const executor = createActionExecutor({ supabase: {
    createUserTask: async (...args) => { calls.push(args); return { id: "task-1", title: args[1], due_at: null }; }
  } });
  const result = await executor.execute("create_user_task", {
    title: "להתקשר לבנק", due_at: ""
  }, { phone: "972500000000", userText: "תכניס לי לרשימת המטלות את השיחה לבנק", modelAuthorized: true });
  assert.deepEqual(result, { ok: true, task: { id: "task-1", title: "להתקשר לבנק", due_at: null } });
  assert.deepEqual(calls, [["972500000000", "להתקשר לבנק", null]]);
});

test("task listing distinguishes an empty list from a Supabase failure", async () => {
  const executor = createActionExecutor({ supabase: {
    getOpenUserTasksDetailed: async () => ({ status: "error", tasks: [] })
  } });
  const result = await executor.execute("list_user_tasks", {}, {
    phone: "972500000000", userText: "מה נשאר לי פתוח", modelAuthorized: true
  });
  assert.deepEqual(result, { ok: false, error: "task_store_unavailable" });
});

test("ambiguous task completion never updates a task", async () => {
  const calls = [];
  const executor = createActionExecutor({ supabase: {
    getOpenUserTasks: async () => [
      { id: "1", title: "להתקשר לבנק" },
      { id: "2", title: "לבדוק חשבון בנק" }
    ],
    completeUserTask: async (...args) => { calls.push(args); return true; }
  } });
  const result = await executor.execute("complete_user_task", { title: "בנק" }, {
    phone: "972500000000", userText: "סיימתי את מה שקשור לבנק", modelAuthorized: true
  });
  assert.deepEqual(result, { ok: false, error: "ambiguous_task" });
  assert.equal(calls.length, 0);
});

test("task cancellation updates only the unique matching open task", async () => {
  const calls = [];
  const executor = createActionExecutor({ supabase: {
    getOpenUserTasks: async () => [{ id: "task-9", title: "לשלוח מסמך" }],
    cancelUserTask: async (...args) => { calls.push(args); return true; }
  } });
  const result = await executor.execute("cancel_user_task", { title: "לשלוח מסמך" }, {
    phone: "972500000000", userText: "עזוב את המשימה של שליחת המסמך", modelAuthorized: true
  });
  assert.deepEqual(result, { ok: true, cancelled: "לשלוח מסמך" });
  assert.deepEqual(calls, [["972500000000", "task-9"]]);
});

test("task rescheduling validates the new date before updating", async () => {
  const calls = [];
  const executor = createActionExecutor({ supabase: {
    getOpenUserTasks: async () => [{ id: "task-10", title: "לחדש רישיון" }],
    updateUserTask: async (...args) => { calls.push(args); return true; }
  } });
  const result = await executor.execute("reschedule_user_task", {
    title: "לחדש רישיון", due_at: "2027-01-10T08:00:00.000Z"
  }, { phone: "972500000000", userText: "תזיז את המשימה למועד אחר", modelAuthorized: true });
  assert.deepEqual(result, {
    ok: true, updated: "לחדש רישיון", due_at: "2027-01-10T08:00:00.000Z"
  });
  assert.deepEqual(calls, [["972500000000", "task-10", "2027-01-10T08:00:00.000Z"]]);
});
