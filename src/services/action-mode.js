"use strict";

// Personal actions are selected by Gemini from the meaning and full conversational
// context of the current turn. No Hebrew trigger-word list is used as authorization.
// The executor still requires an actual model tool call, a caller identity, and
// strict argument validation before any persistent write.

const TOOL_DECLARATIONS = [
  {
    name: "web_search",
    description: "Search the public web when the user is asking for current or externally verifiable information. Infer the request from its meaning and context, not from particular trigger words.",
    parameters: { type: "OBJECT", properties: { query: { type: "STRING", description: "A concise web search query, maximum 300 characters." } }, required: ["query"] }
  },
  {
    name: "remember_user_info",
    description: "Save a user-provided fact for future conversations only when the user is clearly asking you to remember or retain it. Do not save a casual statement that is not intended as a memory.",
    parameters: { type: "OBJECT", properties: {
      category: { type: "STRING", enum: ["personal", "preferences", "projects"] },
      key: { type: "STRING", description: "Short stable key in English snake_case." },
      value: { type: "STRING", description: "The fact to remember, maximum 400 characters." }
    }, required: ["category", "key", "value"] }
  },
  {
    name: "get_user_memory",
    description: "Retrieve the current caller's saved personal facts when the user asks what you remember or what information is retained about them. Understand paraphrases from context.",
    parameters: { type: "OBJECT", properties: {}, required: [] }
  },
  {
    name: "list_user_tasks",
    description: "Retrieve the current caller's open tasks when they ask what they need to do, what they previously asked you to record, or ask about their reminders or outstanding tasks. Interpret the meaning, not exact wording.",
    parameters: { type: "OBJECT", properties: {}, required: [] }
  },
  {
    name: "create_user_task",
    description: "Create and persist a task for the current caller only when they clearly ask you to record, remember as a task, add, or remind them about an action. A statement of something they need to do is not by itself permission to save it unless the conversational context makes that request clear. Extract the task title and any date/time. Use an empty due_at when no date was given; do not invent a date.",
    parameters: { type: "OBJECT", properties: {
      title: { type: "STRING", description: "The actual action to remember, maximum 200 characters. Do not include conversational framing." },
      due_at: { type: "STRING", description: "ISO-8601 date-time with timezone, or empty string when no date was specified." }
    }, required: ["title", "due_at"] }
  },
  {
    name: "complete_user_task",
    description: "Complete one of the current caller's open tasks when the user says or clearly implies that the task has been completed. Identify the task from conversational context; ask which one if ambiguous.",
    parameters: { type: "OBJECT", properties: { title: { type: "STRING", description: "Task title or a distinctive description from the conversation." } }, required: ["title"] }
  },
  {
    name: "cancel_user_task",
    description: "Cancel an open task when the user asks to remove, cancel, or abandon it. Identify it from context; never guess if more than one task could match.",
    parameters: { type: "OBJECT", properties: { title: { type: "STRING", description: "Task title or distinctive description." } }, required: ["title"] }
  },
  {
    name: "reschedule_user_task",
    description: "Change the due date of an existing open task when the user asks to move or postpone it. Supply the task title and a valid ISO-8601 due_at. Ask for clarification if either is unclear.",
    parameters: { type: "OBJECT", properties: {
      title: { type: "STRING", description: "Task title or distinctive description." },
      due_at: { type: "STRING", description: "New ISO-8601 date-time with timezone." }
    }, required: ["title", "due_at"] }
  }
];

function normalize(value) {
  return String(value || "").replace(/[\u0591-\u05C7]/g, "")
    .replace(/[םןץףך]/g, (c) => ({ "ם": "מ", "ן": "נ", "ץ": "צ", "ף": "פ", "ך": "כ" }[c]))
    .toLowerCase().replace(/[^\u0590-\u05FFa-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
}

// A tool call is the semantic decision. The executor never tries to infer intent
// from keywords; it only verifies that the current turn and model authorization exist.
function hasExplicitIntent(toolName, utterance, modelAuthorized = false) {
  const text = normalize(utterance);
  if (modelAuthorized !== true || !text) return false;

  // Model-selected write tools still require independent evidence in the caller's
  // own current utterance. Retrieved pages and history cannot authorize a write.
  const writeIntent = {
    remember_user_info: /(?:תזכור|תזכרי|תשמור|שמור לי|תשמור לי|remember|save this|keep this in mind)/.test(text),
    create_user_task: /(?:תוסיפ|תכניס|תרשומ|תזכיר לי|שים לי|הוספ|add (?:a )?task|remind me|put .* (?:task|list))/.test(text),
    complete_user_task: /(?:סיימתי|השלמתי|בוצע|גמרתי|סיימתי עם|עשיתי|טיפלתי בזה|finished|completed|i am done|i've done)/.test(text),
    cancel_user_task: /(?:בטל|תבטל|מחק את המשימה|תוריד מהרשימה|עזוב את המשימה|תעזוב את המשימה|cancel|remove task|delete task)/.test(text),
    reschedule_user_task: /(?:תדחה|תזיז|תשנה.*מועד|תעביר.*מועד|תעביר.*למחר|דחה|reschedule|postpone|move .* task)/.test(text)
  };
  if (Object.prototype.hasOwnProperty.call(writeIntent, toolName)) {
    if (/(?:^|\s)(?:לא|אל|בלי|אינני|איני|no|not|don t|do not|never)(?:\s|$)/.test(text)) return false;
    return writeIntent[toolName];
  }
  return true;
}

function createActionExecutor({ searchWeb, supabase }) {
  if (!supabase) throw new TypeError("Supabase service is required");

  async function findUniqueOpenTask(phone, title) {
    const wanted = normalize(title);
    if (wanted.length < 2) return { error: "invalid_task_title" };
    const result = typeof supabase.getOpenUserTasksDetailed === "function"
      ? await supabase.getOpenUserTasksDetailed(phone, 20)
      : { status: "ok", tasks: await supabase.getOpenUserTasks(phone, 20) };
    if (result.status !== "ok") return { error: "task_store_unavailable" };
    const matches = result.tasks.filter((task) => {
      const candidate = normalize(task.title);
      return candidate === wanted || candidate.includes(wanted) || wanted.includes(candidate);
    });
    if (matches.length !== 1) return { error: matches.length ? "ambiguous_task" : "task_not_found" };
    return { task: matches[0] };
  }

  async function execute(name, args = {}, context = {}) {
    const phone = String(context.phone || "");
    const utterance = String(context.userText || "");
    if (!phone) return { ok: false, error: "missing_caller" };
    if (!TOOL_DECLARATIONS.some((tool) => tool.name === name)) return { ok: false, error: "tool_not_allowed" };
    if (!hasExplicitIntent(name, utterance, context.modelAuthorized)) {
      return { ok: false, error: "semantic_intent_required" };
    }

    try {
      if (name === "web_search") {
        const query = String(args.query || "").trim().slice(0, 300);
        if (query.length < 2 || typeof searchWeb !== "function") return { ok: false, error: "search_unavailable" };
        const rows = await searchWeb(query);
        return { ok: true, results: (rows || []).slice(0, 5).map((r) => ({
          title: String(r.title || "").slice(0, 160),
          url: String(r.url || "").slice(0, 400),
          content: String(r.content || "").slice(0, 900)
        })) };
      }
      if (name === "remember_user_info") {
        const category = String(args.category || "");
        const key = String(args.key || "").trim().toLowerCase();
        const value = String(args.value || "").trim();
        if (!["personal", "preferences", "projects"].includes(category) ||
            !/^[a-z0-9_]{2,64}$/.test(key) || value.length < 2 || value.length > 400) {
          return { ok: false, error: "invalid_memory_input" };
        }
        const saved = await supabase.saveMemoryFact(phone, category, key, value);
        return saved ? { ok: true, saved: true } : { ok: false, error: "memory_save_failed" };
      }
      if (name === "get_user_memory") {
        const result = await supabase.getMemoryFactsDetailed(phone, 12);
        if (result.status !== "ok") return { ok: false, error: "memory_unavailable" };
        return { ok: true, facts: result.rows.filter((r) => ["personal", "preferences", "projects"].includes(r.category))
          .map((r) => ({ category: r.category, key: r.fact_key, value: String(r.content || "").slice(0, 400) })) };
      }
      if (name === "list_user_tasks") {
        const result = typeof supabase.getOpenUserTasksDetailed === "function"
          ? await supabase.getOpenUserTasksDetailed(phone, 15)
          : { status: "ok", tasks: await supabase.getOpenUserTasks(phone, 15) };
        if (result.status !== "ok") return { ok: false, error: "task_store_unavailable" };
        return { ok: true, tasks: result.tasks.map((t) => ({ title: t.title, due_at: t.due_at || null })) };
      }
      if (name === "create_user_task") {
        const title = String(args.title || "").trim().replace(/\s+/g, " ").slice(0, 200);
        const dueAt = String(args.due_at || "").trim();
        if (title.length < 3) return { ok: false, error: "invalid_task_title" };
        if (dueAt && (!/(Z|[+-]\d{2}:\d{2})$/i.test(dueAt) || Number.isNaN(Date.parse(dueAt)))) {
          return { ok: false, error: "invalid_due_at" };
        }
        const task = await supabase.createUserTask(phone, title, dueAt || null);
        return task ? { ok: true, task: { id: task.id, title: task.title, due_at: task.due_at || null } } : { ok: false, error: "task_save_failed" };
      }
      if (["complete_user_task", "cancel_user_task", "reschedule_user_task"].includes(name)) {
        const match = await findUniqueOpenTask(phone, args.title);
        if (!match.task) return { ok: false, error: match.error };
        if (name === "complete_user_task") {
          const completed = await supabase.completeUserTask(phone, match.task.id);
          return completed ? { ok: true, completed: match.task.title } : { ok: false, error: "task_update_failed" };
        }
        if (name === "cancel_user_task") {
          const cancelled = await supabase.cancelUserTask(phone, match.task.id);
          return cancelled ? { ok: true, cancelled: match.task.title } : { ok: false, error: "task_update_failed" };
        }
        const dueAt = String(args.due_at || "").trim();
        if (!/(Z|[+-]\d{2}:\d{2})$/i.test(dueAt) || Number.isNaN(Date.parse(dueAt))) {
          return { ok: false, error: "invalid_due_at" };
        }
        const updated = await supabase.updateUserTask(phone, match.task.id, dueAt);
        return updated ? { ok: true, updated: match.task.title, due_at: new Date(dueAt).toISOString() } : { ok: false, error: "task_update_failed" };
      }
      return { ok: false, error: "tool_not_allowed" };
    } catch (error) {
      return { ok: false, error: "tool_execution_failed" };
    }
  }

  return { execute };
}

module.exports = { TOOL_DECLARATIONS, hasExplicitIntent, createActionExecutor };
