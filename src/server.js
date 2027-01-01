// ==========================================
// 🚀 קובץ השרת הראשי המלא (לוגים מפורטים + Google TTS לפי טלפון + היזכרות לפי נושא)
// ==========================================

const express = require("express");
const axios = require("axios");
const FormData = require("form-data");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const ROOT_DIR = path.resolve(__dirname, "..");
const ffmpeg = require("fluent-ffmpeg");

try {
  const ffmpegInstaller = require("@ffmpeg-installer/ffmpeg");
  if (ffmpegInstaller && ffmpegInstaller.path) {
    ffmpeg.setFfmpegPath(ffmpegInstaller.path);
  }
} catch (_) {}

const config = require("./config");
const prompts = require("./services/prompts");
const supabase = require("./services/supabase");
const { normalizePhone, safeEqualSecret, safeErrorMeta, isWebhookAuthorized } = require("./utils/security");
const { createKeyedQueue, createBoundedTtlMap, createIdempotencyGuard } = require("./utils/runtime");
const { resolveConsentAction, parseConsentAnswer } = require("./utils/consent");
const { sanitizeYemotText } = require("./utils/yemot-text");
const { createOpenAICompatibleClient } = require("./services/ai/openai-compatible");
const { createGeminiClient, toInteractionTools } = require("./services/ai/gemini");
const { createAudioService } = require("./services/media");
const { createTrialStore } = require("./services/trial-store");
const { createTrialGateHandler } = require("./routes/trial-gate");
const { createContextService, createAssistantTools } = require("./services/assistant");
const { createVoiceHandler } = require("./routes/voice");
const { createSubsAdminHandler } = require("./routes/subs-admin");
const { detectSongIntent } = require("./utils/song-intent");
const {
  expandSemanticTokens, resolveProjectReference, createProjectMemoryRecord, createExplicitProjectMemoryRecord, createProjectUpdateMemoryRecord, hasProjectUpdateSignal, mergeProjectMemoryRecord, isVagueProjectReference,
  buildMemoryContextBrief, rankSemanticMemories, classifyConversationTopic,
  shouldMentionPreviousTopic, shouldGenerateConversationTopicSummary, shouldUseSemanticRecall,
  parseInitiativeMarker, classifyInitiativeFeedback, buildInitiativeMarker, selectProactiveProject, detectRecurringIssue, inferExplicitProjectStatus,
  detectExplicitPreferences, greetingFor
} = require("./utils/conversation");
const { parseTaskRequest, parseHebrewDateTime } = require("./utils/task-engine");
const { TOOL_DECLARATIONS, createActionExecutor } = require("./services/action-mode");

// קבצים זמניים נכתבים לתיקיית עבודה ייעודית מחוץ לקוד, כדי לא להשאיר זבל בתיקיית הפרויקט
const WORK_DIR = path.join(os.tmpdir(), "yemot-bot-work");
try {
  fs.mkdirSync(WORK_DIR, { recursive: true });
} catch (err) {
  console.error("❌ [Config] לא ניתן ליצור תיקיית עבודה זמנית:", safeErrorMeta(err));
}

// דחייה לא מטופלת לא תפיל את התהליך באמצע שיחה. היא נרשמת בלי נתוני משתמש
process.on("unhandledRejection", (reason) => {
  console.error("❌ [UnhandledRejection]", safeErrorMeta(reason));
});

const app = express();
app.set("trust proxy", 1);

// Authenticate before parsing webhook bodies or recording telemetry.
const WEBHOOK_SECRET = process.env.BOT_WEBHOOK_SECRET || process.env.WEBHOOK_SECRET || "";
if (!WEBHOOK_SECRET) console.error("❌ [Config] BOT_WEBHOOK_SECRET לא מוגדר. כל הקריאות ייחסמו");
if (!supabase.isConfigured()) console.error("❌ [Config] SUPABASE_SERVICE_ROLE_KEY לא מוגדר. בדיקת חסימות תיכשל סגור וכל שיחה רגילה תיחסם");
// Query-string authentication remains enabled by default for backward compatibility with existing Yemot API modules.
// Disable it after configuring Yemot to send x-webhook-secret; query values can appear in upstream access logs.
const WEBHOOK_QUERY_SECRET_ENABLED = process.env.WEBHOOK_QUERY_SECRET_ENABLED !== "false";
if (WEBHOOK_QUERY_SECRET_ENABLED) {
  console.warn("⚠️ [Auth] Legacy query-string webhook secret is enabled; set WEBHOOK_QUERY_SECRET_ENABLED=false after header migration");
}
function isAuthorized(req) {
  const querySecret = req.query?.secret ?? req.query?.webhook_secret;
  return Boolean(WEBHOOK_SECRET) && isWebhookAuthorized(
    WEBHOOK_SECRET,
    req.get("x-webhook-secret") || "",
    typeof querySecret === "string" ? querySecret : "",
    WEBHOOK_QUERY_SECRET_ENABLED
  );
}
app.use((req, res, next) => {
  if ((req.path === "/" || req.path === "/process-audio") && !isAuthorized(req)) return res.status(403).type("text/plain").send("forbidden");
  next();
});

// ---- Decoy transfer (masked number -> real line) ----
// Mounted BEFORE the body parsers and the telemetry middleware below:
// this route must leave no trace — no telemetry row, no console output,
// no DB/file writes (see src/routes/decoy.js). It answers ONLY requests
// authenticated as coming from the decoy Yemot system; everything else
// gets the same generic hangup. Secrets/target live only in .env
// (DECOY_WEBHOOK_SECRET / DECOY_DID / DECOY_TARGET_SYSTEM).
const { createDecoyTransferHandler } = require("./routes/decoy");
const decoyTransferHandler = createDecoyTransferHandler({
  getSecret: () => process.env.DECOY_WEBHOOK_SECRET || "",
  getDecoyDid: () => process.env.DECOY_DID || "",
  getTargetSystem: () => process.env.DECOY_TARGET_SYSTEM || "",
  normalizePhone, safeEqualSecret
});
app.post("/decoy/transfer",
  express.urlencoded({ extended: false, limit: "16kb" }),
  express.json({ limit: "16kb" }),
  decoyTransferHandler);

app.use(express.urlencoded({ extended: false, limit: "256kb" }));
app.use(express.json({ limit: "256kb" }));

// Request telemetry is recorded only after webhook authentication.
app.use((req, res, next) => {
  const startedAt = Date.now();
  const trace = {
    requestId: crypto.randomUUID(), phases: [], meta: {},
    record(name, durationMs, status = "ok", details = {}) {
      if (this.phases.length >= 80) return;
      this.phases.push({
        name: String(name).slice(0, 64),
        duration_ms: Number.isFinite(durationMs) ? Math.max(0, Math.round(durationMs)) : null,
        status: String(status || "ok").slice(0, 16),
        details: details && typeof details === "object" ? details : {}
      });
    }
  };
  req.performanceTrace = trace;
  res.on("finish", () => {
    if (req.path === "/health" || req.path === "/live") return;
    supabase.recordTelemetry({
      event_type: "voice_request", component: "webhook",
      status: res.statusCode >= 500 ? "error" : res.statusCode >= 400 ? "warning" : "success",
      duration_ms: Date.now() - startedAt,
      details: {
        request_id: trace.requestId, method: req.method, path: req.path,
        status_code: res.statusCode,
        response_bytes: Number(res.getHeader("content-length")) || null,
        phases: trace.phases, meta: trace.meta
      }
    }).catch(() => {});
  });
  next();
});

const ADMIN_PHONES = [...new Set([
  process.env.ADMIN_PHONE,
  process.env.ADMIN_PHONE_2,
  process.env.ADMIN_PHONES
].flatMap((value) => String(value || "").split(",")).map(normalizePhone).filter(Boolean))];
// Keep the original single-admin value available for integrations that still expect it.
const ADMIN_PHONE = ADMIN_PHONES[0] || "";
const ADMIN_PASSWORD = (process.env.ADMIN_PASSWORD || "").replace(/\s+/g, "");
const processedCalls = createIdempotencyGuard({ ttlMs: 2 * 60 * 1000, maxEntries: 20000 });
// Serialize stateful requests from the same caller while allowing different callers to run concurrently.
const callerRequestQueue = createKeyedQueue({ maxKeys: 10000, maxPendingPerKey: 2 });
const conversationHistory = createBoundedTtlMap({ maxEntries: 10000, ttlMs: 10 * 60 * 1000 });
const requestLimits = new Map();
const localBannedUsers = createBoundedTtlMap({ maxEntries: 10000, ttlMs: 24 * 60 * 60 * 1000 });
const AI_BUDGET_MS = 22000;
// Time kept aside for the fallback model so a hanging primary can never
// burn the whole AI budget: primary gets at most AI_BUDGET_MS minus this,
// the fallback always gets at least this (see splitAiBudget).
const AI_FALLBACK_RESERVE_MS = Math.max(0, Math.min(12000, Number.parseInt(process.env.GEMINI_FALLBACK_RESERVE_MS || "8000", 10) || 0));
// המודל הברירת מחדל. מודלי 2.5 הוצאו משימוש למשתמשים חדשים
const GEMINI_DEFAULT_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
const GEMINI_FAST_MODEL = process.env.GEMINI_FAST_MODEL || "gemini-3.5-flash-lite";
const GEMINI_SMART_MODEL = process.env.GEMINI_SMART_MODEL || "gemini-3.5-flash-lite";

const RECALL_STOP_WORDS = new Set([
  "אתה", "זוכר", "זוכרת", "שאתמול", "אתמול", "היום", "שלשום", "היה", "היתה", "הייתה",
  "לנו", "שיחה", "שיחות", "דיברנו", "על", "בנוגע", "לזה", "מה", "איך", "למה", "מתי",
  "איפה", "מי", "האם", "אפשר", "תגיד", "תזכיר", "לי", "שלי", "היי", "נושא", "קודם", "קודמת"
]);

// מזהה קובץ שמע למתקשר. המספר עצמו לא נכנס לשם הקובץ (ולכן גם לא ללוגים): משתמשים בחתימה חד-כיוונית
function buildCallerAudioId(phone, callId = "") {
  const phoneTag = crypto
    .createHmac("sha256", WEBHOOK_SECRET || "yemot-bot")
    .update(String(phone || "caller"))
    .digest("hex")
    .slice(0, 10);
  // Hyphen is Yemot's type separator in f- playback references, so it
  // must never reach a file name (a hyphenated ApiCallId would break
  // playback of the TTS file). Underscore only.
  const safeCall = String(callId || "")
    .replace(/[^\dA-Za-z_]/g, "")
    .slice(-10);
  const rand = Math.random().toString(36).slice(2, 6);
  return safeCall ? `u${phoneTag}_${safeCall}_${rand}` : `u${phoneTag}_${Date.now()}_${rand}`;
}

function isTopicRecallQuestion(text) {
  return /זוכר|דיברנו|היה לנו שיחה|שיחה על|תזכיר לי|בנוגע ל|מה דיברנו/i.test(String(text || "")) || isVagueProjectReference(text);
}

// מחזיר את המילים שאחרי הטריגר הראשון שנמצא (לשם / עיר)
function extractAfterTrigger(normalized, triggers, maxWords = 1) {
  for (const trigger of triggers) {
    const idx = normalized.indexOf(trigger);
    if (idx === -1) continue;
    const value = normalized
      .slice(idx + trigger.length)
      .trim()
      .split(" ")
      .filter(Boolean)
      .slice(0, maxWords)
      .join(" ");
    if (value.length >= 2) return value;
  }
  return null;
}

function extractTopicKeywords(text) {
  const cleaned = String(text || "")
    .replace(/[^\u0590-\u05FFa-zA-Z0-9\s]/g, " ")
    .toLowerCase();

  return cleaned
    .split(/\s+/)
    .map((w) => (w.length > 3 ? w.replace(/^(ה|ו|ב|ל|מ|כ|ש)(?=.{2,})/, "") : w))
    .filter((w) => w.length >= 2 && !RECALL_STOP_WORDS.has(w));
}

const REQUEST_LIMIT_MAX_KEYS = 10000;
const checkRateLimit = (phone, isAdmin = false) => {
  if (!phone) return false;
  const now = Date.now();
  const recent = (requestLimits.get(phone) || []).filter((t) => now - t < 60000);
  if (recent.length >= (isAdmin ? 30 : 10)) { requestLimits.set(phone, recent); return false; }
  recent.push(now);
  if (!requestLimits.has(phone) && requestLimits.size >= REQUEST_LIMIT_MAX_KEYS) {
    // קודם מנקים רשומות שפג תוקפן. אם המפה עדיין מלאה, מוציאים את הוותיקה ביותר, ולא חוסמים מתקשרים חדשים
    for (const [key, times] of requestLimits) {
      if (!times.length || now - times[times.length - 1] > 60000) requestLimits.delete(key);
    }
    while (requestLimits.size >= REQUEST_LIMIT_MAX_KEYS) {
      const oldest = requestLimits.keys().next().value;
      if (oldest === undefined) break;
      requestLimits.delete(oldest);
    }
  }
  requestLimits.set(phone, recent);
  return true;
};

setInterval(() => {
  const now = Date.now();
  for (const [phone, session] of conversationHistory.entries()) {
    if (session.lastActive && now - session.lastActive > 10 * 60 * 1000) {
      if (session.timer) clearTimeout(session.timer);
      conversationHistory.delete(phone);
      console.log("🧹 [Session Cleanup] נוקה סשן לא פעיל");
    }
  }
}, 60 * 1000);

const normalizeText = (text) => {
  if (!text) return "";
  return text
    .replace(/[\u0591-\u05C7]/g, "")
    .replace(/[,.?!:;'"״׳`_\-*~#–—&?=<>/()\\[\]{}]/g, " ")
    .replace(/ם/g, "מ")
    .replace(/ן/g, "נ")
    .replace(/ץ/g, "צ")
    .replace(/ף/g, "פ")
    .replace(/ך/g, "כ")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
};


// זיהוי פקודות שליטה קצרות והנחיות שיחה. הפקודות אינן משנות פעולות עסקיות או משימות.
function classifyConversationControl(input) {
  const text = normalizeText(input);
  if (/(?:תחזור על התשובה|תחזור על מה שאמרת|תגיד שוב|תגידי שוב|לא שמעתי|תקריא שוב|חזור על התשובה)/.test(text)) return "repeat";
  if (/(?:תקצר|בקצרה|תענה קצר|קצר ולענינ|בלי חפירות|אינ לי זמנ|אני ממהר)/.test(text)) return "concise";
  if (/(?:תפרט|תסביר לעומק|תסביר בהרחבה|יותר פירוט)/.test(text)) return "detailed";
  return null;
}

function buildConversationGuidance(input) {
  const text = normalizeText(input);
  const guidance = [];
  if (/(?:לא לזה התכוונתי|לא הבנת אותי|זה לא מה ששאלתי|התכוונתי ל)/.test(text)) {
    guidance.push("המשתמש מתקן את ההבנה שלך. קבל את התיקון, בדוק מחדש את ההקשר ואת דבריו הקודמים, וענה מחדש לפי הכוונה המתוקנת. אל תגן על הפרשנות הקודמת ואל תחזור עליה.");
  }
  if (/(?:תסביר אחרת|במילימ אחרות|לא הבנתי|לא ברור לי|תנסה להסביר שוב)/.test(text)) {
    guidance.push("המשתמש מבקש הסבר חלופי. אל תחזור על אותו ניסוח; הסבר בפשטות, עם דוגמה קצרה ורק אם היא מועילה.");
  }
  if (/(?:אני ממהר|אינ לי זמנ|תכלס|רק תגיד לי|בלי הקדמות)/.test(text)) {
    guidance.push("המשתמש מבקש להגיע ישר לעניין. תן קודם את התשובה המעשית, בקצרה וללא הקדמה.");
  }
  if (/(?:תקצר|בקצרה|תענה קצר|קצר ולענינ|בלי חפירות)/.test(text)) {
    guidance.push("המשתמש מבקש לקצר את התשובה הקודמת. תן עכשיו את עיקרי הדברים בלבד, בלי לחזור על ההקדמה ובלי לאבד פרטים חיוניים.");
  }
  if (/(?:תפרט|תסביר לעומק|תסביר בהרחבה|יותר פירוט)/.test(text)) {
    guidance.push("המשתמש מבקש להרחיב את התשובה הקודמת. המשך מאותה נקודה, הוסף את הפרטים החסרים ודוגמאות מועילות, ואל תחזור על כל מה שכבר נאמר.");
  }
  if (/(?:אני מתוסכל|זה מתסכל|זה מעצבן|אני לא מצליח להבינ)/.test(text)) {
    guidance.push("ייתכן שהמשתמש מתוסכל. הגב בסבלנות ובכבוד, הכרה קצרה בקושי, ואז הצע צעד אחד ברור. אל תאבחן את מצבו ואל תאריך בהתנצלות.");
  }
  if (/(?:שלב אחרי שלב|צעד אחרי צעד|תסביר שלב שלב|תדריך אותי)/.test(text)) {
    guidance.push("המשתמש מבקש הדרכה. חלק את ההסבר לשלבים קטנים וממוספרים, תן בכל פעם פעולה ברורה, ואל תעמיס צעדים שאינם נחוצים.");
  }
  if (/(?:רק התשובה|בלי הסברים|רק כן או לא)/.test(text)) {
    guidance.push("ענה רק על מה שנשאל, בתשובה ישירה וקצרה. אל תוסיף רקע אלא אם הוא חיוני לבטיחות או לדיוק.");
  }
  return guidance.length ? "\n\nהנחיות התאמה לשיחה הנוכחית:\n- " + guidance.join("\n- ") : "";
}

// מבקש מהמתקשר להקליט תשובה. הטקסט עובר את אותה סניטציה כמו תשובות TTS
const audioService = createAudioService({ axios, ffmpeg, workDir: WORK_DIR, sanitizeYemotText, safeErrorMeta });
const {
  sendYemotTtsResponse, sendYemotFileResponse, generateAndUploadGoogleTts
} = audioService;

const geminiClient = createGeminiClient({ post: axios.post.bind(axios) });
const callGeminiSimple = (model, payload, geminiApiKey, timeoutMs = 12000) =>
  geminiClient.generateContent({ model, payload, apiKey: geminiApiKey, timeoutMs });
const callGeminiInteraction = (options) => geminiClient.createInteraction(options);
const contextService = createContextService({
  axios, supabase, safeErrorMeta, rankSemanticMemories, callGeminiSimple,
  fastModel: GEMINI_FAST_MODEL
});
const { searchWithTavily } = contextService;
// New-songs list for Roni: the song library index (ivr2:3/library.txt)
// holds titles + addedAt; /music/library does not return titles.
// Same DownloadFile pattern voice.js uses for recordings.
const fetchNewSongsLibrary = async () => {
  const token = String(process.env.YM_API_TOKEN || "").trim();
  if (!token) return null;
  try {
    const res = await axios.get("https://www.call2all.co.il/ym/api/DownloadFile", {
      params: { token, path: "ivr2:/3/library.txt" },
      responseType: "arraybuffer", timeout: 8000,
      maxContentLength: 5 * 1024 * 1024, maxBodyLength: 5 * 1024 * 1024
    });
    if (!res.data || res.data.length === 0) return null;
    return Buffer.from(res.data).toString("utf-8");
  } catch (err) {
    console.warn("[New Songs] library.txt download failed:", err?.response?.status || err?.code || err?.message);
    return null;
  }
};
const actionExecutor = createActionExecutor({ supabase, searchWeb: searchWithTavily, fetchNewSongsLibrary });

const assistantTools = createAssistantTools({
  axios, config, supabase, safeErrorMeta, normalizeText, normalizePhone,
  callGeminiSimple, generateAndUploadGoogleTts, sendYemotFileResponse, sendYemotTtsResponse,
  GEMINI_DEFAULT_MODEL, GEMINI_FAST_MODEL, GEMINI_SMART_MODEL,
  ADMIN_PHONE, ADMIN_PASSWORD, localBannedUsers
});
const trialStore = createTrialStore({ supabase, safeErrorMeta });
const { handleAudioRequest } = createVoiceHandler({
  axios, path, config, prompts, supabase, normalizePhone, safeEqualSecret, safeErrorMeta,
  resolveConsentAction, parseConsentAnswer, createOpenAICompatibleClient,
  detectSongIntent, expandSemanticTokens,
  resolveProjectReference, createProjectMemoryRecord, createExplicitProjectMemoryRecord, createProjectUpdateMemoryRecord, hasProjectUpdateSignal, mergeProjectMemoryRecord, isVagueProjectReference, buildMemoryContextBrief,
  classifyConversationTopic, shouldMentionPreviousTopic, shouldGenerateConversationTopicSummary,
  shouldUseSemanticRecall, parseInitiativeMarker, classifyInitiativeFeedback, buildInitiativeMarker,
  selectProactiveProject, detectRecurringIssue, inferExplicitProjectStatus, detectExplicitPreferences,
  greetingFor, parseTaskRequest, parseHebrewDateTime, TOOL_DECLARATIONS,
  ADMIN_PHONE, ADMIN_PHONES, ADMIN_PASSWORD, processedCalls, conversationHistory, localBannedUsers,
  AI_BUDGET_MS, AI_FALLBACK_RESERVE_MS, GEMINI_DEFAULT_MODEL, GEMINI_FAST_MODEL, GEMINI_SMART_MODEL,
  buildCallerAudioId, isTopicRecallQuestion, extractAfterTrigger, extractTopicKeywords,
  checkRateLimit, normalizeText, classifyConversationControl, buildConversationGuidance,
  callGeminiSimple, callGeminiInteraction, toInteractionTools, actionExecutor, isAuthorized, callerRequestQueue,
  audioService, contextService, assistantTools,
  trialStore
});

// ---- Unified trial gate (extensions 1-5, one shared 10-minute trial) ----
// GET /trial/check: JSON check for any server in the system (Roni,
// chaiim-boot for songs/gemara/nav). GET|POST /trial/gate: Yemot api
// entry gate for the playfile extensions (news 2, podcasts 4, info 5).
// POST /billing/yemot: Yemot keva success (LogCreditCardOK poller) ->
// subscriber for one month. All three require the webhook secret.
const trialGate = createTrialGateHandler({
  trialStore, supabase, isAuthorized, normalizePhone, sanitizeYemotText
});
app.get("/trial/check", trialGate.checkHandler);
app.all("/trial/gate", trialGate.gateHandler);
app.post("/billing/yemot", trialGate.billingYemotHandler);

// Liveness is intentionally independent of Supabase and safe for frequent platform probes.
app.get("/live", (_req, res) => res.status(200).json({ ok: true }));

// Which commit is actually deployed (Render sets RENDER_GIT_COMMIT).
app.get("/version", (_req, res) => res.status(200).json({
  ok: true,
  commit: process.env.RENDER_GIT_COMMIT || null,
  uptime: Math.round(process.uptime())
}));

// Readiness keeps Render's existing /health path but caches the DB probe briefly,
// coalesces concurrent probes, and avoids writing telemetry for health traffic.
let healthProbe = { checkedAt: 0, database: "not_checked", inFlight: null };
async function getHealthDatabaseStatus() {
  if (!supabase.isConfigured()) return "not_configured";
  if (Date.now() - healthProbe.checkedAt < 10000) return healthProbe.database;
  if (!healthProbe.inFlight) {
    healthProbe.inFlight = supabase.ping()
      .then(() => { healthProbe.database = "ok"; })
      .catch(() => { healthProbe.database = "error"; })
      .then(() => {
        healthProbe.checkedAt = Date.now();
        healthProbe.inFlight = null;
        return healthProbe.database;
      });
  }
  return healthProbe.inFlight;
}

// בדיקת בריאות: בלי secret מוחזר רק מצב כללי. פרטי התצורה מוחזרים רק לבקשה מאומתת
app.get("/health", async (req, res) => {
  const database = await getHealthDatabaseStatus();
  const ok = database === "ok";
  const statusCode = ok ? 200 : 503;
  if (!isAuthorized(req)) return res.status(statusCode).json({ ok });

  const body = { ok, uptime: Math.round(process.uptime()), dependencies: {
    supabase: database, gemini_configured: Boolean(process.env.GEMINI_API_KEYS || process.env.GEMINI_API_KEY),
    tavily_search_configured: Boolean(process.env.TAVILY_API_KEY),
    google_search_configured: Boolean(process.env.GEMINI_API_KEYS || process.env.GEMINI_API_KEY),
    search_provider: String(process.env.SEARCH_PROVIDER || "tavily").toLowerCase() === "google" ? "google" : "tavily",
    deepgram_configured: Boolean(process.env.DEEPGRAM_API_KEY), yemot_configured: Boolean(process.env.YM_API_TOKEN),
    webhook_secret_configured: Boolean(WEBHOOK_SECRET)
  }};
  return res.status(statusCode).json(body);
});
// ---- Subscriber management (owner only, webhook-secret protected) ----
// The list is never public: every route requires the webhook secret
// (x-webhook-secret header or ?secret=, same as the voice webhook).
// Add/remove also sync the trial record's `subscribed` flag, so a
// subscriber is exempt from the 10-minute trial limit.
app.get("/admin/subscribers", async (req, res) => {
  if (!isAuthorized(req)) return res.status(403).type("text/plain").send("forbidden");
  try {
    const rows = await supabase.listSubscribers({ includeInactive: req.query.all === "1" });
    return res.json({ ok: true, count: rows.length, subscribers: rows });
  } catch (err) {
    console.error("❌ [Admin subscribers list]", safeErrorMeta(err));
    return res.status(500).json({ ok: false, error: "subscriber list unavailable" });
  }
});

app.get("/admin/subscribers/check", async (req, res) => {
  if (!isAuthorized(req)) return res.status(403).type("text/plain").send("forbidden");
  const phone = normalizePhone(req.query.phone || "");
  if (!phone) return res.status(400).json({ ok: false, error: "valid phone required" });
  try {
    const row = await supabase.getSubscriber(phone);
    // Effective validity: inside the month AND payment OK.
    const subscribed = Boolean(row && row.status === "active" && row.active !== false && !row.expiredReason);
    return res.json({ ok: true, phone, subscribed, subscriber: row || null });
  } catch (err) {
    console.error("❌ [Admin subscribers check]", safeErrorMeta(err));
    return res.status(500).json({ ok: false, error: "subscriber check unavailable" });
  }
});

app.post("/admin/subscribers", async (req, res) => {
  if (!isAuthorized(req)) return res.status(403).type("text/plain").send("forbidden");
  const phone = normalizePhone(req.body?.phone || "");
  if (!phone) return res.status(400).json({ ok: false, error: "valid phone required" });
  try {
    const row = await supabase.addSubscriber(phone, {
      notes: req.body?.notes || "",
      source: req.body?.source || "api",
      paymentStatus: req.body?.paymentStatus || "manual"
    });
    if (!row) return res.status(500).json({ ok: false, error: "could not add subscriber" });
    return res.json({ ok: true, subscriber: row });
  } catch (err) {
    console.error("❌ [Admin subscribers add]", safeErrorMeta(err));
    return res.status(500).json({ ok: false, error: "could not add subscriber" });
  }
});

app.delete("/admin/subscribers", async (req, res) => {
  if (!isAuthorized(req)) return res.status(403).type("text/plain").send("forbidden");
  const phone = normalizePhone(req.query.phone || req.body?.phone || "");
  if (!phone) return res.status(400).json({ ok: false, error: "valid phone required" });
  try {
    const removed = await supabase.removeSubscriber(phone);
    if (!removed) return res.status(404).json({ ok: false, error: "subscriber not found" });
    return res.json({ ok: true, phone, subscribed: false });
  } catch (err) {
    console.error("❌ [Admin subscribers remove]", safeErrorMeta(err));
    return res.status(500).json({ ok: false, error: "could not remove subscriber" });
  }
});

app.post("/admin/subscribers/renew", async (req, res) => {
  if (!isAuthorized(req)) return res.status(403).type("text/plain").send("forbidden");
  const phone = normalizePhone(req.body?.phone || "");
  if (!phone) return res.status(400).json({ ok: false, error: "valid phone required" });
  try {
    const row = await supabase.renewSubscriber(phone, { source: req.body?.source || "api-renew" });
    if (!row) return res.status(404).json({ ok: false, error: "subscriber not found, inactive, or payment failed" });
    return res.json({ ok: true, subscriber: row });
  } catch (err) {
    console.error("❌ [Admin subscribers renew]", safeErrorMeta(err));
    return res.status(500).json({ ok: false, error: "could not renew subscriber" });
  }
});

// Owner marks a charge outcome manually (e.g. Grow Light dashboard says
// the charge failed, or the owner collected cash and clears a failure).
// paymentStatus: manual | paid | failed | cancelled. Failed/cancelled
// lapse the subscription on the next call; paid/manual restore it
// while the month is still live.
app.post("/admin/subscribers/payment-status", async (req, res) => {
  if (!isAuthorized(req)) return res.status(403).type("text/plain").send("forbidden");
  const phone = normalizePhone(req.body?.phone || "");
  const paymentStatus = String(req.body?.paymentStatus || "");
  if (!phone || !["manual", "paid", "failed", "cancelled"].includes(paymentStatus)) {
    return res.status(400).json({ ok: false, error: "valid phone and paymentStatus required" });
  }
  try {
    const row = await supabase.setSubscriberPaymentStatus(phone, paymentStatus);
    if (!row) return res.status(404).json({ ok: false, error: "subscriber not found" });
    return res.json({ ok: true, subscriber: row });
  } catch (err) {
    console.error("❌ [Admin subscribers payment status]", safeErrorMeta(err));
    return res.status(500).json({ ok: false, error: "could not set payment status" });
  }
});

// ---- Billing webhook (Grow Light, when connected) ----
// Point Grow Light's subscription webhook at POST /billing/webhook with
// the webhook secret (same ?secret= / header as the voice webhook).
// Events: payment_succeeded (charge went through: paid month extended),
// payment_failed (charge failed: subscription lapses at once),
// subscription_cancelled / card_expired (same lapse). Until Grow Light
// is connected, the same effect is available manually via
// POST /admin/subscribers/payment-status. Unknown events are ignored
// (200) so the provider does not retry them forever.
app.post("/billing/webhook", async (req, res) => {
  if (!isAuthorized(req)) return res.status(403).type("text/plain").send("forbidden");
  const body = req.body || {};
  const event = String(body.event || body.type || "");
  const phone = normalizePhone(body.phone || body.customer_phone || body.metadata?.phone || "");
  if (!phone) return res.json({ ok: true, ignored: "no phone in webhook" });
  try {
    if (event === "payment_succeeded" || event === "subscription_charged" || event === "invoice_paid") {
      const row = await supabase.recordPaymentSuccess(phone, { source: "billing-webhook" });
      return res.json({ ok: true, event, subscriber: row || null });
    }
    if (event === "payment_failed" || event === "invoice_payment_failed" || event === "charge_failed") {
      const row = await supabase.recordPaymentFailure(phone, { reason: event });
      return res.json({ ok: true, event, subscriber: row || null });
    }
    if (event === "subscription_cancelled" || event === "subscription_canceled" || event === "card_expired") {
      const row = await supabase.setSubscriberPaymentStatus(phone, "cancelled");
      return res.json({ ok: true, event, subscriber: row || null });
    }
    return res.json({ ok: true, ignored: event || "unknown event" });
  } catch (err) {
    console.error("❌ [Billing webhook]", safeErrorMeta(err));
    return res.status(500).json({ ok: false, error: "billing webhook failed" });
  }
});

// ---- Phone DTMF subscriber menu (extension 9/3/4) ----
// Same webhook-secret auth as the voice webhook; the handler itself
// additionally requires the caller number to be an admin number.
const subsAdminHandler = createSubsAdminHandler({
  supabase, adminPhones: ADMIN_PHONES, isAuthorized, normalizePhone,
  sanitizeYemotText, checkRateLimit
});
app.all("/subs-admin", subsAdminHandler);

app.all("/", handleAudioRequest);
app.all("/process-audio", handleAudioRequest);

const PORT = process.env.PORT || 10000;
app.listen(PORT, () => {
  console.log(`🚀 Server running on port ${PORT}`);
});

// אבחון: אילו קבצי Secret קיימים בפועל, כדי לוודא את הנתיב של cookies
try {
  const secretsDir = "/etc/secrets";
  console.log(`🔐 [Secrets] ${fs.existsSync(secretsDir) ? `קבצים: ${fs.readdirSync(secretsDir).join(", ") || "ריק"}` : "התיקייה /etc/secrets לא קיימת"}`);
} catch (err) {
  console.warn("⚠️ [Secrets] לא ניתן לקרוא את /etc/secrets:", safeErrorMeta(err));
}
