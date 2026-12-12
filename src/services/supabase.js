// ==========================================
// 🗄️ קובץ חיבור ופעולות מול Supabase
// ==========================================

const axios = require("axios");
const { safeErrorMeta } = require("../utils/security");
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

/**
 * Stable key for the private song library. Keep Hebrew final-letter and
 * punctuation normalization consistent for both reads and writes.
 */
function normalizeSongLookupTitle(value) {
  return String(value || "")
    .normalize("NFKC")
    .replace(/[\u0591-\u05C7]/g, "")
    .replace(/ם/g, "מ").replace(/ן/g, "נ").replace(/ץ/g, "צ").replace(/ף/g, "פ").replace(/ך/g, "כ")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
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
        select: "history,language,persona,user_name,user_city,blocked_attempts,pending_task_flow,last_song,updated_at",
        limit: 1
      }
    });
    const row = response.data?.[0];
    if (!row) return null;
    if (Date.now() - new Date(row.updated_at).getTime() > SESSION_TTL_MS) return null;
    return {
      history: Array.isArray(row.history) ? row.history : [],
      language: row.language || "he",
      persona: row.persona || "רוני",
      userName: row.user_name ?? null,
      userCity: row.user_city ?? null,
      blockedAttempts: row.blocked_attempts || 0,
      pendingTaskFlow: row.pending_task_flow || null,
      lastSong: row.last_song || null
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
        history: session.history || [],
        language: session.language || "he",
        persona: session.persona || "רוני",
        user_name: session.userName ?? null,
        user_city: session.userCity ?? null,
        blocked_attempts: session.blockedAttempts || 0,
        pending_task_flow: session.pendingTaskFlow || null,
        last_song: session.lastSong || null,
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

const SONG_LOOKUP_STOP_WORDS = new Set(["של","את","על","עם","לי","לו","לה","לנו","שיר","השיר","שירים","מוזיקה","תשמיע","תשמיעי","תשמיעו","להשמיע","תנגן","תנגני","אני","רוצה","לשמוע","בבקשה","אפשר"]);
function songLookupTokens(value) { return normalizeSongLookupTitle(value).split(" ").filter((token) => token.length >= 2 && !SONG_LOOKUP_STOP_WORDS.has(token)); }
function songTokenDistance(a, b) {
  const previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = previous[0]; previous[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const above = previous[j];
      previous[j] = Math.min(previous[j] + 1, previous[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return previous[b.length];
}
function scoreSongLibraryMatch(requestedTitle, savedTitle) {
  const requested = songLookupTokens(requestedTitle), saved = songLookupTokens(savedTitle);
  if (requested.length < 2 || saved.length < 2) return 0;
  const used = new Set(); let matched = 0;
  for (const token of requested) {
    let bestIndex = -1, bestDistance = Infinity;
    for (let i = 0; i < saved.length; i++) {
      if (used.has(i)) continue;
      const candidate = saved[i];
      const distance = token === candidate ? 0 : (Math.min(token.length, candidate.length) >= 4 ? songTokenDistance(token, candidate) : Infinity);
      const allowedDistance = Math.max(token.length, candidate.length) >= 8 ? 2 : 1;
      if (distance <= allowedDistance && distance < bestDistance) { bestDistance = distance; bestIndex = i; }
    }
    if (bestIndex >= 0) { used.add(bestIndex); matched++; }
  }
  return matched / Math.max(requested.length, saved.length);
}

async function claimSongUpload(phone, requestToken) {
  if (!ENABLED || !phone || !requestToken) return { allowed: false, reason: "unavailable" };
  try {
    const response = await http.post("/rpc/claim_song_upload", {
      p_phone: String(phone), p_request_token: String(requestToken)
    }, { timeout: 5000 });
    const row = Array.isArray(response.data) ? response.data[0] : response.data;
    return {
      allowed: Boolean(row?.allowed),
      retryAt: row?.retry_at || null,
      reason: row?.reason || null
    };
  } catch (err) {
    console.error("❌ [Song quota] לא ניתן לבדוק מכסה:", safeErrorMeta(err));
    return { allowed: false, reason: "database_error" };
  }
}

async function completeSongUpload(phone, requestToken, title = null, fileName = null) {
  if (!ENABLED || !phone || !requestToken) return false;
  try {
    const response = await http.post("/rpc/complete_song_upload", {
      p_phone: String(phone), p_request_token: String(requestToken),
      p_title: title ? String(title).slice(0, 240) : null,
      p_file_name: fileName ? String(fileName).slice(0, 80) : null
    }, { timeout: 5000 });
    return response.data === true || response.data?.[0] === true;
  } catch (err) {
    console.error("❌ [Song quota] לא ניתן לאשר העלאה מוצלחת:", safeErrorMeta(err));
    return false;
  }
}

async function releaseSongUpload(phone, requestToken) {
  if (!ENABLED || !phone || !requestToken) return false;
  try {
    await http.post("/rpc/release_song_upload", {
      p_phone: String(phone), p_request_token: String(requestToken)
    }, { timeout: 4000 });
    return true;
  } catch (err) {
    console.warn("⚠️ [Song quota] לא ניתן לשחרר שמירת מכסה:", safeErrorMeta(err));
    return false;
  }
}

async function getSongCache(title, yemotFolder = "1") {
  const normalizedTitle = normalizeSongLookupTitle(title);
  if (!ENABLED || normalizedTitle.length < 2 || /^https?:\/\//i.test(String(title || ""))) return null;
  try {
    const response = await http.get("/song_library", { params: {
      yemot_folder: `eq.${String(yemotFolder)}`,
      select: "id,title,normalized_title,youtube_video_id,yemot_file_name,yemot_folder",
      order: "updated_at.desc", limit: 500
    }, timeout: 5000 });
    const rows = Array.isArray(response.data) ? response.data : [];
    if (!rows.length) return null;

    const ids = rows.map((row) => row.id).filter((id) => id !== null && id !== undefined);
    let aliases = [];
    if (ids.length) {
      try {
        const aliasResponse = await http.get("/song_library_aliases", { params: {
          song_id: `in.(${ids.join(",")})`,
          select: "song_id,alias,normalized_alias", limit: 2000
        }, timeout: 4000 });
        aliases = Array.isArray(aliasResponse.data) ? aliasResponse.data : [];
      } catch (aliasError) {
        console.warn("⚠️ [Song Library] קריאת שמות חלופיים נכשלה:", safeErrorMeta(aliasError));
      }
    }

    const aliasesBySong = new Map();
    for (const alias of aliases) {
      const key = String(alias.song_id);
      if (!aliasesBySong.has(key)) aliasesBySong.set(key, []);
      aliasesBySong.get(key).push(alias);
    }

    const exact = rows.find((row) => normalizeSongLookupTitle(row.normalized_title || row.title) === normalizedTitle);
    if (exact) {
      console.log(`⚡ [Song Library] התאמה מדויקת: ${exact.title}`);
      return exact;
    }
    for (const alias of aliases) {
      if (normalizeSongLookupTitle(alias.normalized_alias || alias.alias) === normalizedTitle) {
        const match = rows.find((row) => String(row.id) === String(alias.song_id));
        if (match) {
          console.log(`⚡ [Song Library] התאמה לשם חלופי: "${alias.alias}" → "${match.title}"`);
          return match;
        }
      }
    }

    const rankedBySong = new Map();
    for (const row of rows) {
      const candidates = [row.title, ...(aliasesBySong.get(String(row.id)) || []).map((alias) => alias.alias)];
      const score = Math.max(...candidates.map((candidate) => scoreSongLibraryMatch(title, candidate)), 0);
      if (score >= 0.72) rankedBySong.set(String(row.id), { row, score });
    }
    const ranked = [...rankedBySong.values()].sort((a, b) => b.score - a.score);
    if (!ranked.length) return null;
    const best = ranked[0], second = ranked[1];
    if (second && best.score - second.score < 0.08) {
      console.warn(`⚠️ [Song Library] כמה התאמות דומות; לא נבחר שיר אוטומטית (score=${best.score.toFixed(2)})`);
      return null;
    }
    console.log(`🎯 [Song Library] התאמה גמישה: "${String(title).slice(0, 80)}" → "${best.row.title}" (score=${best.score.toFixed(2)})`);
    return best.row;
  } catch (err) {
    console.warn("⚠️ [Song Library] קריאת המאגר נכשלה; ממשיך במסלול הורדה רגיל:", safeErrorMeta(err));
    return null;
  }
}

function cleanSongDisplayTitle(value) {
  return String(value || "")
    .replace(/^\s*(?:(?:בבקשה\s+)?(?:את\s+)?השיר|תשמיע(?:י|ו)?(?:\s+לי)?|תנגן(?:י|ו)?(?:\s+לי)?|אני\s+רוצה\s+לשמוע)\s+/i, "")
    .replace(/\s+/g, " ").trim().slice(0, 240);
}

async function saveSongCache({ title, youtubeVideoId, yemotFileName, yemotFolder = "1" } = {}) {
  const cleanTitle = cleanSongDisplayTitle(title);
  const normalizedTitle = normalizeSongLookupTitle(cleanTitle);
  const cleanFileName = String(yemotFileName || "");
  const videoId = String(youtubeVideoId || "");
  const folder = String(yemotFolder);
  if (!ENABLED || normalizedTitle.length < 2 || !/^[A-Za-z0-9_-]+\.wav$/i.test(cleanFileName) || !/^[0-9A-Za-z_-]{11}$/.test(videoId)) return false;
  try {
    // One canonical row per actual YouTube video and Yemot folder. Refresh the file mapping
    // when a previously uploaded Yemot file has disappeared and was re-created.
    await http.post("/song_library", {
      title: cleanTitle, normalized_title: normalizedTitle,
      youtube_video_id: videoId, yemot_file_name: cleanFileName,
      yemot_folder: folder, updated_at: new Date().toISOString()
    }, {
      params: { on_conflict: "yemot_folder,youtube_video_id" },
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, timeout: 5000
    });

    const canonicalResponse = await http.get("/song_library", { params: {
      yemot_folder: `eq.${folder}`, youtube_video_id: `eq.${videoId}`,
      select: "id,title,normalized_title", limit: 1
    }, timeout: 4000 });
    const canonical = canonicalResponse.data?.[0];
    if (!canonical?.id) throw new Error("Canonical song row was not returned");

    // Keep the caller's original wording as an alias, including transcription variants.
    const originalTitle = String(title || "").trim().slice(0, 240);
    const aliasTitle = cleanSongDisplayTitle(originalTitle);
    const aliasNormalized = normalizeSongLookupTitle(aliasTitle);
    if (aliasNormalized && aliasNormalized !== normalizeSongLookupTitle(canonical.normalized_title || canonical.title)) {
      await http.post("/song_library_aliases", {
        song_id: canonical.id, alias: aliasTitle, normalized_alias: aliasNormalized
      }, {
        params: { on_conflict: "song_id,normalized_alias" },
        headers: { Prefer: "resolution=ignore-duplicates,return=minimal" }, timeout: 5000
      });
    }
    return true;
  } catch (err) {
    console.warn("⚠️ [Song Library] שמירת השיר/השם החלופי נכשלה:", safeErrorMeta(err));
    return false;
  }
}


async function reserveSongFileNumber(folder = "1", minNext = 0) {
  if (!ENABLED) throw new Error("Supabase is not configured");
  const response = await http.post("/rpc/reserve_song_file_number", {
    p_folder: String(folder), p_min_next: Math.max(0, Number(minNext) || 0)
  }, { timeout: 5000 });
  const value = Number(response.data);
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("Invalid reserved song number");
  return value;
}

async function getSongByVideoId(videoId, folder = "1") {
  if (!ENABLED || !videoId) return null;
  try {
    const response = await http.get("/song_library", { params: {
      youtube_video_id: `eq.${String(videoId)}`, yemot_folder: `eq.${String(folder)}`,
      select: "id,title,normalized_title,youtube_video_id,yemot_file_name,yemot_folder", limit: 1
    }, timeout: 4000 });
    return response.data?.[0] || null;
  } catch (err) { console.warn("⚠️ [Song Library] חיפוש לפי מזהה נכשל:", safeErrorMeta(err)); return null; }
}

async function getSongByFileName(fileName, folder = "1") {
  if (!ENABLED || !fileName) return null;
  try {
    const response = await http.get("/song_library", { params: {
      yemot_file_name: `eq.${String(fileName)}`, yemot_folder: `eq.${String(folder)}`,
      select: "id,title,normalized_title,youtube_video_id,yemot_file_name,yemot_folder", limit: 1
    }, timeout: 4000 });
    return response.data?.[0] || null;
  } catch (err) { console.warn("⚠️ [Song Library] חיפוש לפי קובץ נכשל:", safeErrorMeta(err)); return null; }
}

async function getSongFavorite(phone, videoId) {
  if (!ENABLED || !phone || !videoId) return null;
  try {
    const response = await http.get("/song_favorites", { params: {
      phone: `eq.${String(phone)}`, youtube_video_id: `eq.${String(videoId)}`,
      select: "phone,youtube_video_id,title,file_name,yemot_folder,source_file_name,created_at", limit: 1
    }, timeout: 4000 });
    return response.data?.[0] || null;
  } catch (err) { console.warn("⚠️ [Favorites] בדיקת מועדף נכשלה:", safeErrorMeta(err)); return null; }
}

async function addSongFavorite(phone, song, favoriteFileName) {
  if (!ENABLED || !phone || !song?.youtube_video_id || !song?.yemot_file_name ||
      !/^\d{3,}\.wav$/i.test(String(favoriteFileName || ""))) return false;
  try {
    await http.post("/song_favorites", {
      phone: String(phone), youtube_video_id: String(song.youtube_video_id),
      title: String(song.title || "שיר ללא שם"), file_name: String(favoriteFileName),
      yemot_folder: "3", source_file_name: String(song.yemot_file_name)
    }, {
      params: { on_conflict: "phone,youtube_video_id" },
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, timeout: 5000
    });
    return true;
  } catch (err) { console.warn("⚠️ [Favorites] הוספת מועדף נכשלה:", safeErrorMeta(err)); return false; }
}

async function getSongFavorites(phone, limit = 50) {
  if (!ENABLED || !phone) return [];
  try {
    const response = await http.get("/song_favorites", { params: {
      phone: `eq.${String(phone)}`, select: "title,file_name,yemot_folder,youtube_video_id,created_at",
      order: "created_at.asc,id.asc", limit: Math.min(Math.max(Number(limit) || 50, 1), 100)
    }, timeout: 5000 });
    return Array.isArray(response.data) ? response.data : [];
  } catch (err) { console.warn("⚠️ [Favorites] שליפת מועדפים נכשלה:", safeErrorMeta(err)); return []; }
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
      phone: `eq.${phone}`, category: "neq.semantic_memory",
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
  getSongCache,
  saveSongCache,
  claimSongUpload,
  completeSongUpload,
  releaseSongUpload,
  reserveSongFileNumber,
  getSongByVideoId,
  getSongByFileName,
  addSongFavorite,
  getSongFavorite,
  getSongFavorites
};