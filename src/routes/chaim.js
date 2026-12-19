"use strict";

// Chaim phone conversation for Yemot HaMashiach extension 6.
//
// Protocol (same as the existing extension 1 flow in this server):
//   1. Caller enters the api extension -> Yemot calls GET/POST /chaim
//      with ApiPhone / ApiCallId and no recording path.
//      We answer: read=t-<greeting>=path,,record,/Transcription,,no
//      Yemot speaks the greeting, records the caller, and calls us again.
//   2. Yemot calls /chaim again with path=/Transcription/<file>.wav.
//      We download the recording (DownloadFile), transcribe it (Deepgram),
//      ask Gemini for a short spoken Hebrew reply, and answer:
//      id_list_message=t-<reply>&go_to_folder=/6
//      Re-entering extension 6 starts the next turn; the greeting is only
//      spoken once per call, later turns use an empty read prompt.
//
// Secrets come only from environment variables already used by this server:
//   BOT_WEBHOOK_SECRET (checked by server.js middleware, also for /chaim)
//   YM_API_TOKEN, DEEPGRAM_API_KEY, GEMINI_API_KEYS / GEMINI_API_KEY
// Optional: CHAIM_ALLOWED_PHONES (comma separated caller allowlist),
//           CHAIM_GEMINI_MODEL (defaults to the server fast model env).

const UNSAFE_YEMOT_CHARS = /[,.?!:;'"״׳`_\-*~#–—&?=<>/()\\[\]{}]/g;
const GREETING = "שלום אני חיים איזה כיף שהתקשרת דבר איתי חופשי ואני מקשיב";
const FALLBACK = "סליחה לא הצלחתי לענות כרגע נסה לומר את זה שוב";
const NOT_HEARD = "לא שמעתי טוב דבר שוב בבקשה";
const GOODBYE = "היה כיף לדבר איתך להתראות";
const SESSION_TTL_MS = 30 * 60 * 1000;
const MAX_HISTORY_TURNS = 12;
const RATE_LIMIT_PER_MINUTE = 30;

function sanitizeYemotText(text, maxLength = 600) {
  const clean = String(text ?? "")
    .replace(/[\r\n]+/g, " ")
    .replace(UNSAFE_YEMOT_CHARS, " ")
    .replace(/\s+/g, " ")
    .trim();
  return maxLength > 0 ? clean.slice(0, maxLength).trim() : clean;
}

function normalizePhone(value) {
  let digits = String(value || "").replace(/\D/g, "");
  if (digits.startsWith("972")) digits = "0" + digits.slice(3);
  return digits.length >= 9 && digits.length <= 15 ? digits : "";
}

function isHangupPhrase(text) {
  const clean = sanitizeYemotText(text, 0);
  const words = clean.split(" ").filter(Boolean);
  if (!words.length || words.length > 4) return false;
  return ["להתראות", "סיימנו", "נתק", "תנתק", "ביי", "שלום ותודה", "תודה להתראות"]
    .some((phrase) => clean === phrase || clean.startsWith(phrase + " "));
}

function envKeys(env, ...names) {
  return names
    .flatMap((name) => String(env[name] || "").split(","))
    .map((key) => key.trim().replace(/^["'`\s]+|["'`\s]+$/g, ""))
    .filter(Boolean);
}

function createChaimHandler(deps = {}) {
  const axios = deps.axios;
  const geminiClient = deps.geminiClient;
  const env = deps.env || process.env;
  const model = deps.model || env.CHAIM_GEMINI_MODEL || env.GEMINI_FAST_MODEL || "gemini-3.5-flash-lite";
  const sessions = new Map();
  const rateLimits = new Map();

  function getSession(key) {
    const now = Date.now();
    let session = sessions.get(key);
    if (!session || now - session.lastActive > SESSION_TTL_MS) {
      session = { greeted: false, history: [], lastActive: now };
      sessions.set(key, session);
    }
    session.lastActive = now;
    if (sessions.size > 5000) {
      for (const [k, v] of sessions) if (now - v.lastActive > SESSION_TTL_MS) sessions.delete(k);
    }
    return session;
  }

  function rateLimited(phone) {
    const now = Date.now();
    const recent = (rateLimits.get(phone) || []).filter((t) => now - t < 60000);
    recent.push(now);
    rateLimits.set(phone, recent);
    return recent.length > RATE_LIMIT_PER_MINUTE;
  }

  function send(res, body) {
    res.set("Content-Type", "text/plain; charset=utf-8");
    return res.send(body);
  }
  const sendRead = (res, text) =>
    send(res, "read=t-" + sanitizeYemotText(text, 500) + "=path,,record,/Transcription,,no");
  const sendSayAndReturn = (res, text) =>
    send(res, "id_list_message=t-" + sanitizeYemotText(text) + "&go_to_folder=/6");
  const sendHangup = (res, text) =>
    send(res, "id_list_message=t-" + sanitizeYemotText(text) + "&go_to_folder=hangup");

  async function downloadRecording(token, sentPath) {
    const url = "https://www.call2all.co.il/ym/api/DownloadFile?token=" +
      encodeURIComponent(token) + "&path=" + encodeURIComponent(sentPath);
    const response = await axios.get(url, {
      responseType: "arraybuffer", timeout: 8000,
      maxContentLength: 25 * 1024 * 1024, maxBodyLength: 25 * 1024 * 1024
    });
    if (!response.data || response.data.length === 0) throw new Error("empty recording");
    return Buffer.from(response.data);
  }

  async function transcribe(audioBuffer) {
    if (typeof deps.transcribe === "function") return deps.transcribe(audioBuffer);
    const apiKey = String(env.DEEPGRAM_API_KEY || "").trim();
    if (!apiKey) throw new Error("DEEPGRAM_API_KEY missing");
    const params = new URLSearchParams({ model: "nova-3", language: "multi", smart_format: "true" });
    params.append("language_hint", "he");
    const response = await axios.post(
      "https://api.deepgram.com/v1/listen?" + params.toString(),
      audioBuffer,
      { headers: { Authorization: "Token " + apiKey, "Content-Type": "audio/wav" }, timeout: 10000 }
    );
    return String(response.data?.results?.channels?.[0]?.alternatives?.[0]?.transcript || "").trim();
  }

  async function respond(history, userText) {
    if (typeof deps.respond === "function") return deps.respond(history, userText);
    const keys = envKeys(env, "GEMINI_API_KEYS", "GEMINI_API_KEY");
    if (!keys.length || !geminiClient) throw new Error("GEMINI_API_KEYS missing");
    const contents = [
      ...history.flatMap((turn) => [
        { role: "user", parts: [{ text: turn.user }] },
        { role: "model", parts: [{ text: turn.assistant }] }
      ]),
      { role: "user", parts: [{ text: userText }] }
    ];
    const payload = {
      systemInstruction: {
        parts: [{
          text: "אתה חיים עוזר אישי חם וידידותי שמדבר עם המשתמש בשיחת טלפון בעברית " +
            "ענה בקצרה ובטבעיות כמו בשיחה קולית בדרך כלל משפט עד שלושה משפטים " +
            "בלי רשימות בלי כותרות ובלי סימני פיסוק מיותרים " +
            "אם המשתמש מבקש לסיים היפרד ממנו בחום"
        }]
      },
      contents,
      generationConfig: { maxOutputTokens: 220, temperature: 0.7 }
    };
    let lastError = null;
    for (const key of keys.slice(0, 3)) {
      try {
        const response = await geminiClient.generateContent({ model, payload, apiKey: key, timeoutMs: 15000 });
        const text = (response.data?.candidates?.[0]?.content?.parts || [])
          .map((part) => part.text || "").join(" ").trim();
        if (text) return text;
        lastError = new Error("empty model reply");
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError || new Error("model failed");
  }

  return async function handleChaimRequest(req, res) {
    try {
      const params = { ...(req.query || {}), ...(req.body || {}) };
      const phone = normalizePhone(params.ApiPhone || params.phone);
      if (!phone) return sendHangup(res, "לא זיהיתי מספר טלפון תקין");

      const allowed = envKeys(env, "CHAIM_ALLOWED_PHONES").map(normalizePhone).filter(Boolean);
      if (allowed.length && !allowed.includes(phone)) {
        return sendHangup(res, "השלוחה הזו מיועדת למספר מורשה בלבד");
      }
      if (rateLimited(phone)) return sendSayAndReturn(res, "יש עומס רגעי נסה שוב בעוד דקה");

      const callId = String(params.ApiCallId || params.ApiYFCallId || "");
      const session = getSession(callId ? "call:" + callId : "phone:" + phone);

      const rawPath = [params.path, params.Path, params.ApiPath]
        .map((v) => String(v || "").trim()).find(Boolean) || "";
      const normalizedPath = rawPath.startsWith("ivr2:")
        ? rawPath
        : rawPath.startsWith("/") ? "ivr2:" + rawPath : rawPath ? "ivr2:/" + rawPath : "";
      const recordingPath = /^ivr2:\/Transcription\/[^\/\s]+$/.test(normalizedPath) &&
        !normalizedPath.includes("..") ? normalizedPath : null;

      if (!recordingPath) {
        if (rawPath) return sendRead(res, NOT_HEARD);
        if (!session.greeted) {
          session.greeted = true;
          return sendRead(res, GREETING);
        }
        return sendRead(res, "");
      }

      const token = params.token || params.TOKEN || params.ApiToken || env.YM_API_TOKEN;
      if (!token) return sendRead(res, FALLBACK);

      let transcript = "";
      try {
        const audio = await downloadRecording(token, recordingPath);
        transcript = await transcribe(audio);
      } catch (error) {
        console.warn("[Chaim] transcription failed:", error?.response?.status || error?.code || error?.message);
        return sendRead(res, FALLBACK);
      }
      if (!transcript) return sendRead(res, NOT_HEARD);
      if (isHangupPhrase(transcript)) {
        sessions.delete(callId ? "call:" + callId : "phone:" + phone);
        return sendHangup(res, GOODBYE);
      }

      let reply = "";
      try {
        reply = await respond(session.history, transcript);
      } catch (error) {
        console.warn("[Chaim] model failed:", error?.response?.status || error?.code || error?.message);
        return sendRead(res, FALLBACK);
      }
      reply = sanitizeYemotText(reply) || FALLBACK;
      session.history.push({ user: transcript.slice(0, 500), assistant: reply });
      if (session.history.length > MAX_HISTORY_TURNS) {
        session.history.splice(0, session.history.length - MAX_HISTORY_TURNS);
      }
      return sendSayAndReturn(res, reply);
    } catch (error) {
      console.error("[Chaim] unexpected error:", error?.message);
      try { return sendRead(res, FALLBACK); } catch (_) { return undefined; }
    }
  };
}

module.exports = { createChaimHandler, sanitizeYemotText, normalizePhone, isHangupPhrase, GREETING };
