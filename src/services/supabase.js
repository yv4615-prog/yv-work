// ==========================================
// 🗄️ קובץ חיבור ופעולות מול Supabase
// ==========================================

const axios = require("axios");
const { safeErrorMeta } = require("../utils/security");
const { normalizeTrialRecord } = require("../utils/trial");
const { normalizeSubscriberPhone, normalizeSubscriberRecord, addOneMonth, isSubscriberActive, normalizePaymentStatus } = require("../utils/subscribers");
const { rankConversationMemories } = require("../utils/conversation");

const configuredUrl = String(process.env.SUPABASE_URL || "").replace(/\/+$/, "");
const SUPABASE_URL = configuredUrl && !/\/rest\/v1$/i.test(configuredUrl) ? `${configuredUrl}/rest/v1` : configuredUrl;
// Server-side access must use the dedicated Supabase service-role/secret key.
// Never silently fall back to the publishable/anon key: RLS intentionally has no public policies.
const SUPABASE_KEY = String(process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
const ENABLED = Boolean(SUPABASE_URL && SUPABASE_KEY);
const TZ = "Asia/Jerusalem";


const http = axios.create({
  baseURL: SUPABASE_URL,
  headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`, "Content-Type": "application/json" },
  timeout: 5000
});

// תחילת היום לפי שעון ישראל (השרת רץ ב-UTC, ולכן לא משתמשים ב-setHours)
function israelMidnightIso(now = new Date()) {
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit"
  }).format(now);
  const offset = new Intl.DateTimeFormat("en-US", { timeZone: TZ, timeZoneName: "longOffset" })
    .formatToParts(now)
    .find((p) => p.type === "timeZoneName")?.value?.replace("GMT", "") || "+02:00";
  return new Date(`${day}T00:00:00${offset}`).toISOString();
}

function daysAgoIso(days) {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
}

// נירמול קל לחיפוש: הופך אותיות סופיות לרגילות כדי שההשוואה תתאים לטקסט שנשמר
function normalizeForMatch(text) {
  return String(text || "")
    .replace(/[\u0591-\u05C7]/g, "")
    .replace(/ם/g, "מ").replace(/ן/g, "נ").replace(/ץ/g, "צ").replace(/ף/g, "פ").replace(/ך/g, "כ")
    .toLowerCase();
}

async function logConversation(phone, question, answer, model, userName = null, userCity = null) {
  if (!ENABLED) {
    console.error("❌ [Supabase logConversation] לא מוגדרים SUPABASE_URL ו/או SUPABASE_SERVICE_ROLE_KEY");
    return false;
  }
  try {
    await http.post(
      "/conversation_logs",
      {
        phone: phone || "unknown",
        question: question || "",
        answer: answer || "",
        model: model || "unknown",
        user_name: userName,
        user_city: userCity
      },
      { headers: { Prefer: "return=minimal" } }
    );
    return true;
  } catch (err) {
    console.error("❌ Supabase log error:", safeErrorMeta(err));
    return false;
  }
}

async function isUserBanned(phone) {
  // Fail closed: inability to verify the ban list must never grant access.
  if (!phone) throw new Error("Ban check requires a valid caller phone");
  if (!ENABLED) throw new Error("Supabase service-role configuration is required for ban checks");
  try {
    const response = await http.get("/banned_users", {
      params: { phone: `eq.${phone}`, select: "phone", limit: 1 }
    });
    return Array.isArray(response.data) && response.data.length > 0;
  } catch (err) {
    console.error("❌ Supabase ban check failed; access denied:", safeErrorMeta(err));
    throw new Error("Unable to verify caller ban status; access denied");
  }
}

async function banUser(phone, reason = "חריגה מכללי השימוש") {
  if (!ENABLED || !phone) return false;
  try {
    await http.post(
      "/banned_users",
      { phone, reason },
      { headers: { Prefer: "resolution=merge-duplicates" }, params: { on_conflict: "phone" } }
    );
    return true;
  } catch (err) {
    console.error("❌ Error banning user:", safeErrorMeta(err));
    return false;
  }
}

async function unbanUser(phone) {
  if (!ENABLED || !phone) return false;
  try {
    await http.delete("/banned_users", { params: { phone: `eq.${phone}` } });
    return true;
  } catch (err) {
    console.error("❌ Error unbanning user:", safeErrorMeta(err));
    return false;
  }
}

async function getLatestConversationForToday(phone) {
  if (!ENABLED || !phone) return null;
  try {
    const response = await http.get("/conversation_logs", {
      params: {
        phone: `eq.${phone}`,
        created_at: `gte.${israelMidnightIso()}`,
        order: "id.desc",
        limit: 1
      }
    });
    return response.data?.[0] || null;
  } catch (err) {
    return null;
  }
}

async function getAllConversationsForToday(phone) {
  if (!ENABLED || !phone) return [];
  try {
    const response = await http.get("/conversation_logs", {
      params: {
        phone: `eq.${phone}`,
        created_at: `gte.${israelMidnightIso()}`,
        order: "id.asc"
      }
    });
    return response.data || [];
  } catch (err) {
    return [];
  }
}

// שיחות מהימים האחרונים, בסדר כרונולוגי (הישן לחדש)
async function getRecentConversations(phone, days = 14, limit = 40) {
  if (!ENABLED || !phone) return [];
  try {
    const response = await http.get("/conversation_logs", {
      params: {
        phone: `eq.${phone}`,
        created_at: `gte.${daysAgoIso(days)}`,
        order: "id.desc",
        limit
      },
      timeout: 6000
    });
    return Array.isArray(response.data) ? response.data.reverse() : [];
  } catch (err) {
    console.warn("⚠️ [Supabase getRecentConversations]", safeErrorMeta(err));
    return [];
  }
}

// חיפוש שיחות עבר לפי מילות נושא, ממוין לפי מספר המילים שנמצאו
async function searchConversationsByTopic(phone, topicKeywords = [], days = 14, limit = 5) {
  const rows = await getRecentConversations(phone, days, 60);
  if (!rows.length) return [];

  const keywords = (topicKeywords || [])
    .map((k) => normalizeForMatch(k).trim())
    .filter((k) => k.length >= 2);

  if (!keywords.length) return rows.slice(-limit);

  return rows
    .map((row) => {
      const pool = normalizeForMatch(`${row.question || ""} ${row.answer || ""}`);
      const score = keywords.filter((kw) => pool.includes(kw)).length;
      return { row, score };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => (b.score - a.score) || ((b.row.id || 0) - (a.row.id || 0)))
    .slice(0, limit)
    .map((item) => item.row);
}

// השם או העיר האחרונים שנשמרו למספר, ללא מגבלת זמן
async function latestValueForUser(phone, column) {
  if (!ENABLED || !phone) return null;
  try {
    const response = await http.get("/conversation_logs", {
      params: {
        phone: `eq.${phone}`,
        [column]: "not.is.null",
        order: "id.desc",
        limit: 1,
        select: column
      }
    });
    return response.data?.[0]?.[column] ?? null;
  } catch (err) {
    return null;
  }
}

// כל השיחות של המספר, בלי הגבלת זמן, בדפים של 500 עד תקרה כוללת
async function getAllUserConversations(phone, maxRows = 5000) {
  if (!ENABLED || !phone) return [];
  const pageSize = 500;
  let all = [];
  let offset = 0;
  try {
    while (all.length < maxRows) {
      const response = await http.get("/conversation_logs", {
        params: {
          phone: `eq.${phone}`,
          select: "question,answer,created_at",
          order: "id.asc",
          limit: pageSize,
          offset
        },
        timeout: 10000
      });
      const page = Array.isArray(response.data) ? response.data : [];
      all = all.concat(page);
      if (page.length < pageSize) break;
      offset += pageSize;
    }
  } catch (err) {
    console.warn("⚠️ [Supabase getAllUserConversations]", safeErrorMeta(err));
  }
  return all.slice(0, maxRows);
}

// וריאנטים של מילה עם אות סופית ובלי, כי הטקסט השמור יכול להכיל כל אחת מהן
function keywordVariants(kw) {
  const variants = [kw];
  const finals = { מ: "ם", נ: "ן", צ: "ץ", פ: "ף", כ: "ך" };
  const last = kw.slice(-1);
  if (finals[last]) variants.push(kw.slice(0, -1) + finals[last]);
  return variants;
}

// חיפוש בכל השיחות של המספר (ללא הגבלת זמן) לפי מילות נושא.
// מחזיר את השיחות התואמות ביותר, בסדר כרונולוגי
async function searchAllConversationsDetailed(phone, keywords = [], limit = 5) {
  if (!ENABLED) return { status: "unavailable", rows: [] };
  if (!phone) return { status: "invalid_request", rows: [] };

  const kws = [...new Set((keywords || [])
    .map((k) => String(k || "").trim())
    .filter((k) => k.length >= 2 && /^[\\u0590-\\u05FFa-zA-Z0-9]+$/.test(k)))].slice(0, 8);
  if (!kws.length) return { status: "ok", rows: [] };

  const clauses = kws
    .flatMap(keywordVariants)
    .flatMap((v) => [`question.ilike.*${v}*`, `answer.ilike.*${v}*`]);

  try {
    const response = await http.get("/conversation_logs", {
      params: {
        phone: `eq.${phone}`,
        or: `(${clauses.join(",")})`,
        select: "id,question,answer,created_at",
        order: "id.desc",
        limit: 100
      },
      timeout: 6500
    });
    const rows = Array.isArray(response.data) ? response.data : [];
    return { status: "ok", rows: rankConversationMemories(rows, kws, limit) };
  } catch (err) {
    console.warn("⚠️ [Supabase searchAllConversations]", safeErrorMeta(err));
    return { status: "error", rows: [], error: safeErrorMeta(err) };
  }
}

async function searchAllConversations(phone, keywords = [], limit = 5) {
  const result = await searchAllConversationsDetailed(phone, keywords, limit);
  return result.rows;
}

// סשן שיחה שנשמר (היסטוריה, שפה, שם, עיר, ניסיונות חסימה). נחשב פג אחרי 10 דקות ללא פעילות
const SESSION_TTL_MS = 10 * 60 * 1000;

async function loadSession(phone) {
  if (!ENABLED || !phone) return null;
  try {
    const response = await http.get("/bot_sessions", {
      params: {
        phone: `eq.${phone}`,
        select: "history,language,persona,user_name,user_city,blocked_attempts,pending_task_flow,updated_at",
        limit: 1
      }
    });
    const row = response.data?.[0];
    if (!row) return null;
    if (Date.now() - new Date(row.updated_at).getTime() > SESSION_TTL_MS) return null;
    const rawHistory = Array.isArray(row.history) ? row.history : [];
    const meta = rawHistory.find((m) => m && m.role === "meta" && m.interactionId);
    return {
      history: rawHistory.filter((m) => m && m.role !== "meta"),
      interactionId: meta?.interactionId || null,
      interactionAt: meta?.interactionAt || null,
      interactionModel: meta?.interactionModel || null,
      language: row.language || "he",
      persona: row.persona || "רוני",
      userName: row.user_name ?? null,
      userCity: row.user_city ?? null,
      blockedAttempts: row.blocked_attempts || 0,
      pendingTaskFlow: row.pending_task_flow || null,
    };
  } catch (err) {
    console.warn("⚠️ [Supabase loadSession]", safeErrorMeta(err));
    return null;
  }
}

// שומר רק שדות שמורשים להישמר. שדות אימות מנהל ו-timer נשארים בזיכרון בלבד
async function saveSession(phone, session) {
  if (!ENABLED || !phone) return false;
  try {
    await http.post(
      "/bot_sessions",
      {
        phone,
        history: [
          ...(session.interactionId
            ? [{ role: "meta", interactionId: session.interactionId, interactionAt: session.interactionAt || null, interactionModel: session.interactionModel || null }]
            : []),
          ...(session.history || [])
        ],
        language: session.language || "he",
        persona: session.persona || "רוני",
        user_name: session.userName ?? null,
        user_city: session.userCity ?? null,
        blocked_attempts: session.blockedAttempts || 0,
        pending_task_flow: session.pendingTaskFlow || null,
        updated_at: new Date().toISOString()
      },
      { headers: { Prefer: "resolution=merge-duplicates" }, params: { on_conflict: "phone" } }
    );
    return true;
  } catch (err) {
    console.error("❌ [Supabase saveSession]", safeErrorMeta(err));
    return false;
  }
}

// ---------- הגדרות חיות (bot_settings) עם מטמון של דקה ----------
let settingsCache = { data: {}, at: 0 };

async function getSettings() {
  if (Date.now() - settingsCache.at < 60000) return settingsCache.data;
  if (!ENABLED) return settingsCache.data;
  try {
    const response = await http.get("/bot_settings", { params: { select: "key,value" } });
    const data = {};
    for (const row of response.data || []) data[row.key] = row.value;
    settingsCache = { data, at: Date.now() };
  } catch (err) {
    console.warn("⚠️ [Supabase getSettings]", safeErrorMeta(err));
    settingsCache.at = Date.now();
  }
  return settingsCache.data;
}

async function setSetting(key, value) {
  if (!ENABLED) return false;
  await http.post(
    "/bot_settings",
    { key, value, updated_at: new Date().toISOString() },
    { headers: { Prefer: "resolution=merge-duplicates" }, params: { on_conflict: "key" } }
  );
  settingsCache = { data: { ...settingsCache.data, [key]: value }, at: Date.now() };
  return true;
}


// ---------- משימות אישיות ומעקב יזום (מבודדות לפי מספר טלפון) ----------
async function createUserTask(phone, title, dueAt = null) {
  const cleanTitle = String(title || "").replace(/\\s+/g, " ").trim().slice(0, 240);
  if (!ENABLED || !phone || cleanTitle.length < 3) return null;
  try {
    const response = await http.post("/user_tasks", {
      phone, title: cleanTitle, status: "open",
      due_at: dueAt && !Number.isNaN(Date.parse(dueAt)) ? new Date(dueAt).toISOString() : null,
      follow_up_after: dueAt && !Number.isNaN(Date.parse(dueAt)) ? new Date(dueAt).toISOString() : new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
    }, { params: { select: "id,title,status,due_at,created_at" }, headers: { Prefer: "return=representation" } });
    return response.data?.[0] || null;
  } catch (err) { console.warn("⚠️ [Task create]", safeErrorMeta(err)); return null; }
}

async function getOpenUserTasks(phone, limit = 10) {
  if (!ENABLED || !phone) return [];
  try {
    const response = await http.get("/user_tasks", { params: {
      phone: `eq.${phone}`, status: "eq.open",
      select: "id,title,due_at,follow_up_after,last_prompted_at,created_at",
      order: "created_at.asc", limit: Math.min(Math.max(Number(limit) || 10, 1), 20)
    }});
    return Array.isArray(response.data) ? response.data : [];
  } catch (err) { console.warn("⚠️ [Task list]", safeErrorMeta(err)); return []; }
}

async function completeUserTask(phone, taskId) {
  if (!ENABLED || !phone || !taskId) return false;
  try {
    const response = await http.patch("/user_tasks", { status: "completed", completed_at: new Date().toISOString() }, {
      params: { phone: `eq.${phone}`, id: `eq.${taskId}`, status: "eq.open" },
      headers: { Prefer: "return=representation" }
    });
    return Array.isArray(response.data) && response.data.length > 0;
  } catch (err) { console.warn("⚠️ [Task complete]", safeErrorMeta(err)); return false; }
}

async function markTaskPrompted(phone, taskId) {
  if (!ENABLED || !phone || !taskId) return false;
  try {
    await http.patch("/user_tasks", { last_prompted_at: new Date().toISOString() }, {
      params: { phone: `eq.${phone}`, id: `eq.${taskId}`, status: "eq.open" },
      headers: { Prefer: "return=minimal" }
    });
    return true;
  } catch (err) { return false; }
}

async function updateUserTask(phone, taskId, dueAt) {
  if (!ENABLED || !phone || !taskId || !dueAt || Number.isNaN(Date.parse(dueAt))) return false;
  try {
    const iso = new Date(dueAt).toISOString();
    const response = await http.patch("/user_tasks", {
      due_at: iso, follow_up_after: iso
    }, { params: { phone: `eq.${phone}`, id: `eq.${taskId}`, status: "eq.open" },
      headers: { Prefer: "return=representation" } });
    return Array.isArray(response.data) && response.data.length > 0;
  } catch (err) { console.warn("⚠️ [Task update]", safeErrorMeta(err)); return false; }
}

async function cancelUserTask(phone, taskId) {
  if (!ENABLED || !phone || !taskId) return false;
  try {
    const response = await http.patch("/user_tasks", { status: "cancelled" }, {
      params: { phone: `eq.${phone}`, id: `eq.${taskId}`, status: "eq.open" },
      headers: { Prefer: "return=representation" } });
    return Array.isArray(response.data) && response.data.length > 0;
  } catch (err) { console.warn("⚠️ [Task cancel]", safeErrorMeta(err)); return false; }
}

// ---------- בדיקות תפעול ----------
async function ping() {
  await http.get("/conversation_logs", { params: { select: "id", limit: 1 }, timeout: 5000 });
  return true;
}

// סטטיסטיקה של היום: סה"כ שיחות, מתקשרים ייחודיים, ופילוח לפי ספק AI
async function adminStats() {
  const response = await http.get("/conversation_logs", {
    params: { created_at: `gte.${israelMidnightIso()}`, select: "phone,model", limit: 5000 }
  });
  const rows = Array.isArray(response.data) ? response.data : [];
  const providers = { gemini: 0, openai: 0, openrouter: 0, none: 0, other: 0 };
  for (const row of rows) {
    const model = String(row.model || "");
    if (model.startsWith("gemini")) providers.gemini++;
    else if (model.startsWith("openai")) providers.openai++;
    else if (model.startsWith("openrouter")) providers.openrouter++;
    else if (model === "none") providers.none++;
    else providers.other++;
  }
  return { total: rows.length, callers: new Set(rows.map((r) => r.phone)).size, providers };
}

// שיחות אחרונות של מספרים שמסתיימים בארבע ספרות נתונות
async function recentLogsByLast4(last4) {
  if (!ENABLED || !/^\d{4}$/.test(last4)) return [];
  try {
    const response = await http.get("/conversation_logs", {
      params: {
        phone: `like.*${last4}`,
        select: "question,answer,created_at",
        order: "id.desc",
        limit: 3
      }
    });
    return Array.isArray(response.data) ? response.data : [];
  } catch (err) {
    return [];
  }
}

// מחיקת כל הנתונים של מספר: שיחות וסשן
async function deleteUserData(phone) {
  if (!ENABLED || !phone) return false;
  const results = await Promise.allSettled([
    http.delete("/conversation_logs", { params: { phone: `eq.${phone}` } }),
    http.delete("/bot_sessions", { params: { phone: `eq.${phone}` } }),
    http.delete("/language_progress", { params: { phone: `eq.${phone}` } }),
    http.delete("/memory_facts", { params: { phone: `eq.${phone}` } }),
    http.delete("/user_tasks", { params: { phone: `eq.${phone}` } }),
    http.delete("/song_favorites", { params: { phone: `eq.${phone}` } })
  ]);
  return results.every(result => result.status === "fulfilled");
}

// ---------- הסכמה לעיבוד ולשמירת נתונים ----------
async function getConsent(phone) {
  if (!phone) return null;
  if (!ENABLED) {
    console.error("❌ [Supabase getConsent] חסרה תצורת Supabase: נדרשים SUPABASE_URL ו-SUPABASE_SERVICE_ROLE_KEY");
    throw new Error("Supabase is not configured; cannot verify caller consent");
  }
  try {
    const response = await http.get("/user_consent", { params: { phone: `eq.${phone}`, select: "status", limit: 1 } });
    return response.data?.[0]?.status ?? null;
  } catch (err) {
    console.error("❌ [Supabase getConsent] status=", err.response?.status || "n/a");
    // A database/network failure is not the same as a missing consent row.
    // Propagate it so the server fails safely instead of asking for consent again.
    throw new Error("Unable to verify caller consent status");
  }
}
function isConsentWriteAllowed(currentStatus, nextStatus) {
  const valid = ["accepted", "declined", "withdrawn", "withdrawal_pending"];
  if (!valid.includes(nextStatus)) return false;
  // Once withdrawal starts, only idempotent retry or finalization is permitted.
  return currentStatus !== "withdrawal_pending" ||
    nextStatus === "withdrawal_pending" || nextStatus === "withdrawn";
}

async function getConsentForWrite(phone) {
  if (!ENABLED) throw new Error("Supabase is not configured; cannot verify current consent state");

  // Unlike the user-facing read helper, this write-path read must distinguish
  // "no consent row" from a database failure. A failed read must never unlock
  // a pending withdrawal.
  try {
    const response = await http.get("/user_consent", {
      params: { phone: `eq.${phone}`, select: "status", limit: 1 }
    });
    return response.data?.[0]?.status ?? null;
  } catch (err) {
    console.error("❌ [Supabase getConsentForWrite] status=", err.response?.status || "n/a");
    throw new Error("Unable to verify current consent state");
  }
}

async function setConsent(phone, status) {
  if (!ENABLED || !phone || !["accepted", "declined", "withdrawn", "withdrawal_pending"].includes(status)) {
    if (!ENABLED) console.error("❌ [Supabase setConsent] לא ניתן לשמור הסכמה: חסרה תצורת Supabase");
    return false;
  }
  try {
    const currentStatus = await getConsentForWrite(phone);
    if (!isConsentWriteAllowed(currentStatus, status)) return false;
    await http.post("/user_consent", { phone, status, updated_at: new Date().toISOString() },
      { headers: { Prefer: "resolution=merge-duplicates" }, params: { on_conflict: "phone" } });
    return true;
  } catch (err) {
    console.error("❌ [Supabase setConsent] status=", err.response?.status || "n/a");
    return false;
  }
}

// ---------- Structured memory and operational telemetry ----------
async function saveMemoryFact(phone, category, factKey, content) {
  if (!ENABLED || !phone || !category || !factKey || !content) return false;
  try {
    // Structured project JSON needs more room than short profile/preferences facts;
    // truncating JSON at 500 chars silently corrupts future project recall.
    const maxLength = category === "projects" ? 3000 : category === "initiative" ? 1000 : 700;
    const safeContent = String(content);
    if (safeContent.length > maxLength) {
      console.warn("⚠️ [Memory save] הרשומה ארוכה מהמגבלה עבור הקטגוריה:", category);
      return false;
    }
    await http.post("/memory_facts", { phone, category, fact_key: factKey, content: safeContent, updated_at: new Date().toISOString() }, {
      headers: { Prefer: "resolution=merge-duplicates" }, params: { on_conflict: "phone,category,fact_key" }
    });
    return true;
  } catch (err) { console.warn("⚠️ [Memory save]", safeErrorMeta(err)); return false; }
}

async function getMemoryFactsDetailed(phone, limit = 12) {
  if (!ENABLED) return { status: "unavailable", rows: [] };
  if (!phone) return { status: "invalid_request", rows: [] };
  try {
    // Keep durable structured facts separate from vector embeddings. Otherwise recent
    // semantic_memory rows can consume the 20-row cap and hide project decisions/preferences.
    const response = await http.get("/memory_facts", { params: {
      phone: `eq.${phone}`, and: "(category.neq.semantic_memory,category.neq.trial_usage)",
      select: "category,fact_key,content,updated_at", order: "updated_at.desc",
      limit: Math.min(Math.max(Number(limit) || 12, 1), 20)
    }, timeout: 4000 });
    return { status: "ok", rows: Array.isArray(response.data) ? response.data : [] };
  } catch (err) {
    console.warn("⚠️ [Memory load]", safeErrorMeta(err));
    return { status: "error", rows: [], error: safeErrorMeta(err) };
  }
}

async function getMemoryFacts(phone, limit = 12) {
  const result = await getMemoryFactsDetailed(phone, limit);
  return result.rows;
}

async function getPreferenceFactsDetailed(phone, limit = 20) {
  if (!ENABLED) return { status: "unavailable", rows: [] };
  if (!phone) return { status: "invalid_request", rows: [] };
  try {
    const response = await http.get("/memory_facts", { params: {
      phone: `eq.${phone}`, category: "eq.preferences",
      select: "category,fact_key,content,updated_at", order: "updated_at.desc",
      limit: Math.min(Math.max(Number(limit) || 20, 1), 30)
    }, timeout: 4000 });
    return { status: "ok", rows: Array.isArray(response.data) ? response.data : [] };
  } catch (err) {
    console.warn("⚠️ [Preference memory load]", safeErrorMeta(err));
    return { status: "error", rows: [], error: safeErrorMeta(err) };
  }
}

async function getInitiativeFactsDetailed(phone, limit = 40) {
  if (!ENABLED) return { status: "unavailable", rows: [] };
  if (!phone) return { status: "invalid_request", rows: [] };
  try {
    const response = await http.get("/memory_facts", { params: {
      phone: `eq.${phone}`, category: "eq.initiative",
      select: "category,fact_key,content,updated_at", order: "updated_at.desc",
      limit: Math.min(Math.max(Number(limit) || 40, 1), 50)
    }, timeout: 4000 });
    return { status: "ok", rows: Array.isArray(response.data) ? response.data : [] };
  } catch (err) {
    console.warn("⚠️ [Initiative memory load]", safeErrorMeta(err));
    return { status: "error", rows: [], error: safeErrorMeta(err) };
  }
}

async function getProjectMemoriesDetailed(phone, limit = 20) {
  if (!ENABLED) return { status: "unavailable", rows: [] };
  if (!phone) return { status: "invalid_request", rows: [] };
  try {
    const response = await http.get("/memory_facts", { params: {
      phone: `eq.${phone}`, category: "eq.projects",
      select: "category,fact_key,content,updated_at", order: "updated_at.desc",
      limit: Math.min(Math.max(Number(limit) || 20, 1), 50)
    }, timeout: 4000 });
    return { status: "ok", rows: Array.isArray(response.data) ? response.data : [] };
  } catch (err) {
    console.warn("⚠️ [Project memory load]", safeErrorMeta(err));
    return { status: "error", rows: [], error: safeErrorMeta(err) };
  }
}

async function saveSemanticMemory(phone, factKey, record) {
  if (!ENABLED || !phone || !factKey || !record || !Array.isArray(record.embedding) || record.embedding.length < 128) return false;
  try {
    const content = JSON.stringify(record);
    if (content.length > 24000) return false;
    await http.post("/memory_facts", {
      phone, category: "semantic_memory", fact_key: String(factKey).slice(0, 90),
      content, updated_at: new Date().toISOString()
    }, { headers: { Prefer: "resolution=merge-duplicates" }, params: { on_conflict: "phone,category,fact_key" }, timeout: 5000 });
    // Bound per-user vector history; recent 180 days are enough for conversational recall.
    const cutoff = new Date(Date.now() - 180 * 86400000).toISOString();
    await http.delete("/memory_facts", { params: {
      phone: `eq.${phone}`, category: "eq.semantic_memory", updated_at: `lt.${cutoff}`
    }, timeout: 4000 }).catch(() => {});
    return true;
  } catch (err) {
    console.warn("⚠️ [Semantic memory save]", safeErrorMeta(err));
    return false;
  }
}

async function getSemanticMemoriesDetailed(phone, limit = 100) {
  if (!ENABLED) return { status: "unavailable", rows: [] };
  if (!phone) return { status: "invalid_request", rows: [] };
  try {
    const response = await http.get("/memory_facts", { params: {
      phone: `eq.${phone}`, category: "eq.semantic_memory",
      select: "fact_key,content,updated_at", order: "updated_at.desc",
      limit: Math.min(Math.max(Number(limit) || 100, 1), 150)
    }, timeout: 5000 });
    return { status: "ok", rows: Array.isArray(response.data) ? response.data : [] };
  } catch (err) {
    console.warn("⚠️ [Semantic memory load]", safeErrorMeta(err));
    return { status: "error", rows: [], error: safeErrorMeta(err) };
  }
}

async function recordTelemetry(event) {
  if (!ENABLED || !event) return false;
  try {
    await http.post("/telemetry_events", {
      event_type: String(event.event_type || "event").slice(0, 60),
      component: String(event.component || "server").slice(0, 60),
      status: String(event.status || "info").slice(0, 20),
      duration_ms: Number.isFinite(event.duration_ms) ? Math.max(0, Math.round(event.duration_ms)) : null,
      details: event.details && typeof event.details === "object" ? event.details : {}
    }, { headers: { Prefer: "return=minimal" }, timeout: 2500 });
    return true;
  } catch (err) { console.warn("⚠️ [Telemetry]", safeErrorMeta(err)); return false; }
}

async function telemetrySummary(hours = 24) {
  if (!ENABLED) return { enabled: false, events: 0, components: {} };
  try {
    const since = new Date(Date.now() - Math.min(Math.max(Number(hours) || 24, 1), 168) * 3600000).toISOString();
    const response = await http.get("/telemetry_events", { params: {
      created_at: `gte.${since}`, select: "component,status,duration_ms", order: "created_at.desc", limit: 2000
    }, timeout: 5000 });
    const rows = Array.isArray(response.data) ? response.data : [];
    const components = {};
    for (const row of rows) {
      const item = components[row.component] || (components[row.component] = { total: 0, errors: 0, durations: [] });
      item.total++;
      if (row.status === "error" || row.status === "failed") item.errors++;
      if (Number.isFinite(row.duration_ms)) item.durations.push(row.duration_ms);
    }
    for (const item of Object.values(components)) {
      item.avg_ms = item.durations.length ? Math.round(item.durations.reduce((a,b)=>a+b,0) / item.durations.length) : null;
      delete item.durations;
    }
    return { enabled: true, events: rows.length, components };
  } catch (err) { return { enabled: true, error: String(safeErrorMeta(err)).slice(0, 160), events: 0, components: {} }; }
}

// ---------- ניסיון חינם (trial usage) ----------
// Preferred store is a dedicated public.trial_usage table (see
// supabase/migrations/*_trial_usage.sql). Until that migration is applied
// in the hosted project, fall back to memory_facts rows with
// category='trial_usage' so the trial works with the existing schema and
// the existing service-role key (PostgREST cannot run DDL).
let trialTableAvailable = null; // null=unknown, true/false once probed

function isMissingTableError(err) {
  const status = err?.response?.status;
  const code = String(err?.response?.data?.code || "");
  return status === 404 || code === "42P01" || code === "PGRST205";
}

// PostgREST PGRST204: the table exists but a column from the newer
// migration (starts_at / expires_at / payment_status) is not there yet.
// Same degraded mode as a missing table: use the memory_facts fallback,
// which stores the same fields as JSON.
function isMissingColumnError(err) {
  return String(err?.response?.data?.code || "") === "PGRST204";
}

function isSubscriberStoreDegraded(err) {
  return isMissingTableError(err) || isMissingColumnError(err);
}

async function getTrialUsage(phone) {
  if (!ENABLED || !phone) return null;
  if (trialTableAvailable !== false) {
    try {
      const response = await http.get("/trial_usage", {
        params: { phone: `eq.${phone}`, select: "*", limit: 1 },
        timeout: 4000
      });
      trialTableAvailable = true;
      return response.data?.[0] || null;
    } catch (err) {
      if (!isMissingTableError(err)) throw err;
      trialTableAvailable = false;
    }
  }
  const response = await http.get("/memory_facts", {
    params: {
      phone: `eq.${phone}`, category: "eq.trial_usage", fact_key: "eq.usage",
      select: "content,updated_at", limit: 1
    },
    timeout: 4000
  });
  const row = response.data?.[0];
  if (!row) return null;
  try {
    return { ...JSON.parse(row.content), updatedAt: row.updated_at };
  } catch (_) {
    return null;
  }
}

async function saveTrialUsage(phone, record) {
  if (!ENABLED || !phone || !record) return false;
  const nowIso = new Date().toISOString();
  if (trialTableAvailable !== false) {
    try {
      await http.post("/trial_usage", {
        phone,
        used_seconds: Math.max(0, Math.round(record.usedSeconds || 0)),
        welcomed: Boolean(record.welcomed),
        warned: Boolean(record.warned),
        subscribed: Boolean(record.subscribed),
        first_seen_at: record.firstSeenAt || nowIso,
        updated_at: nowIso
      }, { headers: { Prefer: "resolution=merge-duplicates" }, params: { on_conflict: "phone" }, timeout: 4000 });
      trialTableAvailable = true;
      return true;
    } catch (err) {
      if (!isMissingTableError(err)) {
        console.warn("⚠️ [Trial save]", safeErrorMeta(err));
        return false;
      }
      trialTableAvailable = false;
    }
  }
  try {
    const content = JSON.stringify({
      usedSeconds: Math.max(0, Math.round(record.usedSeconds || 0)),
      welcomed: Boolean(record.welcomed),
      warned: Boolean(record.warned),
      subscribed: Boolean(record.subscribed),
      subscriberExpired: Boolean(record.subscriberExpired),
      subscriberExpiredReason: record.subscriberExpiredReason || null,
      firstSeenAt: record.firstSeenAt || nowIso
    });
    await http.post("/memory_facts", {
      phone, category: "trial_usage", fact_key: "usage", content, updated_at: nowIso
    }, { headers: { Prefer: "resolution=merge-duplicates" }, params: { on_conflict: "phone,category,fact_key" }, timeout: 4000 });
    return true;
  } catch (err) {
    console.warn("⚠️ [Trial save]", safeErrorMeta(err));
    return false;
  }
}

// ---------- מנויים (18 ש"ח/חודש, פטורים ממגבלת הניסיון) ----------
// Preferred store is a dedicated public.subscribers table (see
// supabase/migrations/*_subscribers.sql). Until that migration is applied
// in the hosted project, fall back to memory_facts rows with
// category='subscriber' so subscriber management works with the existing
// schema and the existing service-role key (PostgREST cannot run DDL).
// Adding a subscriber also sets the trial record's `subscribed` flag so
// the call flow exempts the number; removing clears it again. The flag
// is only a cache: the call flow re-checks the row (expiry + payment
// status) on every call, so a lapsed subscription stops exempting even
// if the flag was never cleared (see routes/voice.js loadTrialRecord).
// Manual subscribers are valid exactly one month from the add date;
// renewSubscriber() extends by one more month from the current expiry
// (or from now, if already lapsed).
let subscriberTableAvailable = null; // null=unknown, true/false once probed

async function syncTrialSubscribed(phone, subscribed) {
  try {
    const stored = await getTrialUsage(phone);
    if (!stored && !subscribed) return true;
    const record = normalizeTrialRecord(stored);
    record.subscribed = Boolean(subscribed);
    if (!subscribed) {
      record.subscriberExpired = false;
      record.subscriberExpiredReason = null;
    }
    return await saveTrialUsage(phone, record);
  } catch (err) {
    console.warn("⚠️ [Subscriber trial sync]", safeErrorMeta(err));
    return false;
  }
}

async function getSubscriberFallback(phone) {
  const response = await http.get("/memory_facts", {
    params: {
      phone: `eq.${phone}`, category: "eq.subscriber", fact_key: `eq.${phone}`,
      select: "fact_key,content,updated_at", limit: 1
    },
    timeout: 4000
  });
  return normalizeSubscriberRecord(response.data?.[0]);
}

async function saveSubscriberFallback(record) {
  const content = JSON.stringify({
    status: record.status,
    addedAt: record.addedAt,
    startsAt: record.startsAt,
    expiresAt: record.expiresAt,
    paymentStatus: record.paymentStatus,
    lastPaymentAt: record.lastPaymentAt,
    lastPaymentFailureAt: record.lastPaymentFailureAt,
    notes: record.notes,
    source: record.source
  });
  await http.post("/memory_facts", {
    phone: record.phone, category: "subscriber", fact_key: record.phone,
    content, updated_at: record.updatedAt
  }, { headers: { Prefer: "resolution=merge-duplicates" }, params: { on_conflict: "phone,category,fact_key" }, timeout: 4000 });
}

async function writeSubscriberRow(record) {
  // Returns true when the dedicated table accepted the row.
  if (subscriberTableAvailable === false) return false;
  try {
    await http.post("/subscribers", {
      phone: record.phone, status: record.status,
      added_at: record.addedAt, updated_at: record.updatedAt,
      starts_at: record.startsAt, expires_at: record.expiresAt,
      payment_status: record.paymentStatus,
      last_payment_at: record.lastPaymentAt,
      last_payment_failure_at: record.lastPaymentFailureAt,
      notes: record.notes, source: record.source
    }, { headers: { Prefer: "resolution=merge-duplicates" }, params: { on_conflict: "phone" }, timeout: 4000 });
    subscriberTableAvailable = true;
    return true;
  } catch (err) {
    if (!isSubscriberStoreDegraded(err)) throw err;
    subscriberTableAvailable = false;
    return false;
  }
}

async function saveSubscriber(record) {
  const wroteTable = await writeSubscriberRow(record);
  if (!wroteTable) await saveSubscriberFallback(record);
  return record;
}

async function addSubscriber(phone, { notes = "", source = "", paymentStatus = "manual", expiresAt = null } = {}) {
  const digits = normalizeSubscriberPhone(phone);
  if (!ENABLED || !digits) return null;
  const nowIso = new Date().toISOString();
  const existing = await getSubscriber(digits).catch(() => null);
  // Idempotent: an already-valid subscriber keeps its current month.
  // Renewal is a separate action (renewSubscriber, phone key 4).
  if (existing && isSubscriberActive(existing, nowIso)) return existing;
  // A caller (phone-admin duration, vm-92) may pass an explicit expiry;
  // it must be a valid future date, otherwise the one-month default.
  const wanted = expiresAt ? new Date(expiresAt) : null;
  const explicitExpiry = wanted && !Number.isNaN(wanted.getTime()) && wanted.getTime() > Date.now()
    ? wanted.toISOString() : null;
  const record = {
    phone: digits,
    status: "active",
    addedAt: existing?.addedAt || nowIso,
    startsAt: nowIso,
    expiresAt: explicitExpiry || addOneMonth(nowIso),
    paymentStatus: normalizePaymentStatus(paymentStatus),
    lastPaymentAt: existing?.lastPaymentAt || null,
    lastPaymentFailureAt: null,
    updatedAt: nowIso,
    notes: String(notes || "").slice(0, 200),
    source: String(source || "").slice(0, 60)
  };
  try {
    await saveSubscriber(record);
  } catch (err) {
    console.warn("⚠️ [Subscriber add]", safeErrorMeta(err));
    return null;
  }
  await syncTrialSubscribed(digits, true);
  return normalizeSubscriberRecord(record, nowIso);
}

async function renewSubscriber(phone, { source = "phone-renew" } = {}) {
  const digits = normalizeSubscriberPhone(phone);
  if (!ENABLED || !digits) return null;
  const nowIso = new Date().toISOString();
  const existing = await getSubscriber(digits).catch(() => null);
  if (!existing || existing.status !== "active") return null;
  // Still valid: extend from the current expiry. Lapsed: a fresh month
  // starts now. A payment-failed / cancelled row cannot be renewed
  // until the payment status is fixed (recordPaymentSuccess does that).
  if (existing.paymentStatus === "failed" || existing.paymentStatus === "cancelled") return null;
  const base = existing.expiresAt && new Date(existing.expiresAt).getTime() > Date.now()
    ? existing.expiresAt : nowIso;
  const record = {
    ...existing,
    startsAt: existing.expiresAt && new Date(existing.expiresAt).getTime() > Date.now()
      ? existing.startsAt : nowIso,
    expiresAt: addOneMonth(base),
    updatedAt: nowIso,
    source: String(source || existing.source || "").slice(0, 60)
  };
  try {
    await saveSubscriber(record);
  } catch (err) {
    console.warn("⚠️ [Subscriber renew]", safeErrorMeta(err));
    return null;
  }
  await syncTrialSubscribed(digits, true);
  return normalizeSubscriberRecord(record, nowIso);
}

// Mark a monthly charge as failed (Grow Light webhook, or the owner
// marking it manually). Takes effect on the very next call: the
// subscription lapses at once and the caller falls back to trial.
async function recordPaymentFailure(phone, { reason = "charge_failed" } = {}) {
  const digits = normalizeSubscriberPhone(phone);
  if (!ENABLED || !digits) return null;
  const nowIso = new Date().toISOString();
  const existing = await getSubscriber(digits).catch(() => null);
  if (!existing) return null;
  const record = {
    ...existing,
    paymentStatus: "failed",
    lastPaymentFailureAt: nowIso,
    updatedAt: nowIso,
    notes: String(reason || "charge_failed").slice(0, 200)
  };
  try {
    await saveSubscriber(record);
  } catch (err) {
    console.warn("⚠️ [Subscriber payment failure]", safeErrorMeta(err));
    return null;
  }
  await syncTrialSubscribed(digits, false);
  return normalizeSubscriberRecord(record, nowIso);
}

// A charge went through (Grow Light webhook): the month is paid, the
// subscription is live again, and the paid month runs from the current
// expiry (or from now if it had already lapsed).
async function recordPaymentSuccess(phone, { source = "billing-webhook" } = {}) {
  const digits = normalizeSubscriberPhone(phone);
  if (!ENABLED || !digits) return null;
  const nowIso = new Date().toISOString();
  const existing = await getSubscriber(digits).catch(() => null);
  if (!existing) return null;
  const base = existing.expiresAt && new Date(existing.expiresAt).getTime() > Date.now()
    ? existing.expiresAt : nowIso;
  const record = {
    ...existing,
    status: "active",
    paymentStatus: "paid",
    lastPaymentAt: nowIso,
    lastPaymentFailureAt: null,
    startsAt: existing.expiresAt && new Date(existing.expiresAt).getTime() > Date.now()
      ? existing.startsAt : nowIso,
    expiresAt: addOneMonth(base),
    updatedAt: nowIso,
    source: String(source || existing.source || "").slice(0, 60)
  };
  try {
    await saveSubscriber(record);
  } catch (err) {
    console.warn("⚠️ [Subscriber payment success]", safeErrorMeta(err));
    return null;
  }
  await syncTrialSubscribed(digits, true);
  return normalizeSubscriberRecord(record, nowIso);
}

// Directly set the payment status (admin REST only): 'manual' | 'paid' |
// 'failed' | 'cancelled'. Failed/cancelled lapse the subscription at
// once; paid/manual restore the trial exemption if the month is live.
async function setSubscriberPaymentStatus(phone, paymentStatus) {
  const digits = normalizeSubscriberPhone(phone);
  if (!ENABLED || !digits) return null;
  const nowIso = new Date().toISOString();
  const existing = await getSubscriber(digits).catch(() => null);
  if (!existing) return null;
  const normalized = normalizePaymentStatus(paymentStatus);
  const record = {
    ...existing,
    paymentStatus: normalized,
    lastPaymentFailureAt: normalized === "failed" ? nowIso : existing.lastPaymentFailureAt,
    updatedAt: nowIso
  };
  try {
    await saveSubscriber(record);
  } catch (err) {
    console.warn("⚠️ [Subscriber payment status]", safeErrorMeta(err));
    return null;
  }
  const effective = normalizeSubscriberRecord(record, nowIso);
  await syncTrialSubscribed(digits, effective.active);
  return effective;
}

// Append a short tag (e.g. a Yemot approval number, `yemot:<approval>`)
// to a subscriber row's notes, for idempotency of the Yemot billing
// hook: a repeated delivery of the same approval must never extend
// the paid month twice.
async function appendSubscriberNote(phone, tag) {
  const digits = normalizeSubscriberPhone(phone);
  const cleanTag = String(tag || "").trim().slice(0, 60);
  if (!ENABLED || !digits || !cleanTag) return null;
  const nowIso = new Date().toISOString();
  const existing = await getSubscriber(digits).catch(() => null);
  if (!existing) return null;
  if (String(existing.notes || "").includes(cleanTag)) return existing;
  const record = {
    ...existing,
    notes: String(existing.notes ? `${existing.notes} ${cleanTag}` : cleanTag).slice(0, 200),
    updatedAt: nowIso
  };
  try {
    await saveSubscriber(record);
  } catch (err) {
    console.warn("⚠️ [Subscriber note]", safeErrorMeta(err));
    return null;
  }
  return normalizeSubscriberRecord(record, nowIso);
}

async function removeSubscriber(phone) {
  const digits = normalizeSubscriberPhone(phone);
  if (!ENABLED || !digits) return false;
  const nowIso = new Date().toISOString();
  const existing = await getSubscriber(digits).catch(() => null);
  if (!existing) return false;
  const record = { ...existing, status: "inactive", updatedAt: nowIso };
  // Keep the table path simple: status flip via PATCH when the table is
  // available, otherwise the fallback row.
  if (subscriberTableAvailable !== false) {
    try {
      const response = await http.patch("/subscribers",
        { status: "inactive", updated_at: nowIso },
        { params: { phone: `eq.${digits}` }, headers: { Prefer: "return=representation" }, timeout: 4000 });
      subscriberTableAvailable = true;
      if (!Array.isArray(response.data) || response.data.length === 0) return false;
    } catch (err) {
      if (!isSubscriberStoreDegraded(err)) {
        console.warn("⚠️ [Subscriber remove]", safeErrorMeta(err));
        return false;
      }
      subscriberTableAvailable = false;
      try {
        await saveSubscriberFallback(record);
      } catch (fallbackErr) {
        console.warn("⚠️ [Subscriber remove fallback]", safeErrorMeta(fallbackErr));
        return false;
      }
    }
  } else {
    try {
      await saveSubscriberFallback(record);
    } catch (err) {
      console.warn("⚠️ [Subscriber remove fallback]", safeErrorMeta(err));
      return false;
    }
  }
  await syncTrialSubscribed(digits, false);
  return true;
}

async function getSubscriber(phone) {
  const digits = normalizeSubscriberPhone(phone);
  if (!ENABLED || !digits) return null;
  if (subscriberTableAvailable !== false) {
    try {
      const response = await http.get("/subscribers", {
        params: { phone: `eq.${digits}`, select: "*", limit: 1 },
        timeout: 4000
      });
      subscriberTableAvailable = true;
      return normalizeSubscriberRecord(response.data?.[0]);
    } catch (err) {
      if (!isSubscriberStoreDegraded(err)) throw err;
      subscriberTableAvailable = false;
    }
  }
  try {
    return await getSubscriberFallback(digits);
  } catch (err) {
    console.warn("⚠️ [Subscriber get]", safeErrorMeta(err));
    return null;
  }
}

async function isSubscriber(phone) {
  const row = await getSubscriber(phone).catch(() => null);
  // Effective validity: active AND inside its month AND payment OK.
  return Boolean(row && isSubscriberActive(row));
}

async function listSubscribers({ includeInactive = false } = {}) {
  if (!ENABLED) return [];
  if (subscriberTableAvailable !== false) {
    try {
      const params = { select: "*", order: "added_at.asc", limit: 500 };
      if (!includeInactive) params.status = "eq.active";
      const response = await http.get("/subscribers", { params, timeout: 5000 });
      subscriberTableAvailable = true;
      return (Array.isArray(response.data) ? response.data : [])
        .map((row) => normalizeSubscriberRecord(row))
        .filter(Boolean);
    } catch (err) {
      if (!isSubscriberStoreDegraded(err)) throw err;
      subscriberTableAvailable = false;
    }
  }
  try {
    const response = await http.get("/memory_facts", {
      params: {
        phone: "not.is.null", category: "eq.subscriber",
        select: "fact_key,content,updated_at", order: "updated_at.asc", limit: 500
      },
      timeout: 5000
    });
    return (Array.isArray(response.data) ? response.data : [])
      .map((row) => normalizeSubscriberRecord(row))
      .filter((row) => row && (includeInactive || row.status === "active"));
  } catch (err) {
    console.warn("⚠️ [Subscriber list]", safeErrorMeta(err));
    return [];
  }
}

// ---------- התקדמות בתרגול שפה (language_progress) ----------
async function loadProgress(phone, language = "en") {
  if (!ENABLED || !phone) return null;
  try {
    const response = await http.get("/language_progress", {
      params: { phone: `eq.${phone}`, language: `eq.${language}`, select: "level,mistakes,sessions,lesson_index", limit: 1 }
    });
    const row = response.data?.[0] || null;
    console.log(`📚 [Progress] נטען: ${row ? `רמה ${row.level || "?"}, שיעור ${row.lesson_index ?? 0}` : "אין התקדמות שמורה"}`);
    return row;
  } catch (err) {
    console.error("❌ [Supabase loadProgress]", safeErrorMeta(err));
    return null;
  }
}

async function saveProgress(phone, language, { level, mistakes, sessions, lessonIndex }) {
  if (!ENABLED || !phone) return false;
  try {
    await http.post(
      "/language_progress",
      {
        phone,
        language,
        level: level || null,
        mistakes: mistakes || {},
        sessions: sessions || 0,
        lesson_index: lessonIndex || 0,
        updated_at: new Date().toISOString()
      },
      { headers: { Prefer: "resolution=merge-duplicates" }, params: { on_conflict: "phone,language" } }
    );
    console.log(`💾 [Progress] נשמר: רמה ${level || "?"}, שיעור ${lessonIndex || 0}`);
    return true;
  } catch (err) {
    console.error("❌ [Supabase saveProgress] לא נשמר:", safeErrorMeta(err));
    return false;
  }
}

// שמות הפונקציות נשארו כמו בקוד הקודם כדי שלא ישתנה server.js
async function getLatestUserNameForToday(phone) {
  return latestValueForUser(phone, "user_name");
}

async function getLatestUserCityForToday(phone) {
  return latestValueForUser(phone, "user_city");
}

module.exports = {
  isConsentWriteAllowed,
  isConfigured: () => ENABLED,
  logConversation,
  isUserBanned,
  banUser,
  unbanUser,
  getLatestConversationForToday,
  getAllConversationsForToday,
  getRecentConversations,
  searchConversationsByTopic,
  getLatestUserNameForToday,
  getLatestUserCityForToday,
  getAllUserConversations,
  searchAllConversations,
  searchAllConversationsDetailed,
  loadSession,
  saveSession,
  getSettings,
  setSetting,
  ping,
  adminStats,
  recentLogsByLast4,
  deleteUserData,
  getConsent,
  setConsent,
  loadProgress,
  saveProgress,
  saveMemoryFact,
  getMemoryFacts,
  getMemoryFactsDetailed,
  getPreferenceFactsDetailed,
  getInitiativeFactsDetailed,
  getProjectMemoriesDetailed,
  saveSemanticMemory,
  getSemanticMemoriesDetailed,
  recordTelemetry,
  telemetrySummary,
  createUserTask,
  getOpenUserTasks,
  completeUserTask,
  markTaskPrompted,
  updateUserTask,
  cancelUserTask,
  getTrialUsage,
  saveTrialUsage,
  addSubscriber,
  renewSubscriber,
  recordPaymentFailure,
  recordPaymentSuccess,
  setSubscriberPaymentStatus,
  removeSubscriber,
  getSubscriber,
  isSubscriber,
  listSubscribers,
  appendSubscriberNote
};