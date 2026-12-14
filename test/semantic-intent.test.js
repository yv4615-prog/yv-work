"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createAssistantTools } = require("../src/services/assistant");

function makeAssistantTools(modelReply) {
  const calls = [];
  const tools = createAssistantTools({
    axios: { get: async () => ({ data: {} }), post: async () => ({ data: {} }) },
    config: {},
    supabase: {},
    safeErrorMeta: () => ({ code: "test" }),
    normalizeText: (value) => String(value || "").toLowerCase().trim(),
    normalizePhone: (value) => String(value || ""),
    callGeminiSimple: async (...args) => {
      calls.push(args);
      return { data: { candidates: [{ content: { parts: [{ text: JSON.stringify(modelReply) }] } }] } };
    },
    generateAndUploadGoogleTts: async () => false,
    sendYemotFileResponse: async () => {},
    sendYemotTtsResponse: async () => {},
    GEMINI_DEFAULT_MODEL: "test",
    GEMINI_FAST_MODEL: "test-fast",
    GEMINI_SMART_MODEL: "test-smart",
    ADMIN_PHONE: "",
    ADMIN_PASSWORD: "",
    localBannedUsers: new Set()
  });
  return { tools, calls };
}

test("semantic intent understands a paraphrased weather request and extracts its city", async () => {
  const { tools, calls } = makeAssistantTools({
    intent: "weather", confidence: 0.96, city: "ירושלים"
  });
  const result = await tools.classifySemanticIntent({
    text: "כדאי לקחת מטרייה כשאני יוצא מחר בירושלים?",
    history: [{ role: "user", content: "אני מתכנן לצאת בבוקר" }],
    apiKeys: ["test-key"]
  });
  assert.deepEqual(result, {
    intent: "weather", confidence: 0.96, city: "ירושלים", name: "", query: "", preferences: null
  });
  assert.equal(calls.length, 1);
  assert.match(calls[0][1].contents[0].parts[0].text, /conversation context, not keywords/i);
});

test("semantic classifier rejects low-confidence or unknown intents", async () => {
  const lowConfidence = makeAssistantTools({ intent: "search", confidence: 0.5 });
  assert.deepEqual(await lowConfidence.tools.classifySemanticIntent({
    text: "אולי כדאי לבדוק את זה", apiKeys: ["test-key"]
  }), { intent: "none", confidence: 0.5 });

  const unknown = makeAssistantTools({ intent: "delete_user_data", confidence: 1 });
  assert.deepEqual(await unknown.tools.classifySemanticIntent({
    text: "תמחק את הנתונים", apiKeys: ["test-key"]
  }), { intent: "none", confidence: 1 });
});

test("semantic classifier fails closed when no model key is configured", async () => {
  const { tools, calls } = makeAssistantTools({ intent: "profile", confidence: 1 });
  assert.deepEqual(await tools.classifySemanticIntent({ text: "מה אתה יודע עלי", apiKeys: [] }), {
    intent: "none", confidence: 0
  });
  assert.equal(calls.length, 0);
});

test("semantic classifier recognizes a conversational reset without exposing deletion actions", async () => {
  const { tools } = makeAssistantTools({ intent: "conversation_reset", confidence: 0.94 });
  assert.equal((await tools.classifySemanticIntent({
    text: "בוא נפתח דף חדש ונאפס את השיחה הנוכחית",
    apiKeys: ["test-key"]
  })).intent, "conversation_reset");
});

test("semantic classifier extracts structured response preferences", async () => {
  const { tools } = makeAssistantTools({
    intent: "preference_update",
    confidence: 0.93,
    preferences: { responseStyle: "concise", tone: "friendly", followUp: null, initiative: "off" }
  });
  const result = await tools.classifySemanticIntent({
    text: "מהיום תדבר איתי יותר בגובה העיניים ותגיע ישר לנקודה, בלי ליזום נושאים",
    apiKeys: ["test-key"]
  });
  assert.deepEqual(result.preferences, {
    responseStyle: "concise", tone: "friendly", followUp: null, initiative: "off"
  });
});

test("semantic classifier supports contextual task and initiative follow-ups", async () => {
  const completed = makeAssistantTools({ intent: "task_followup_complete", confidence: 0.91 });
  assert.equal((await completed.tools.classifySemanticIntent({
    text: "כן, סיימתי את זה",
    history: [{ role: "assistant", content: "הספקת להשלים את המשימה שרשמנו?" }],
    apiKeys: ["test-key"]
  })).intent, "task_followup_complete");

  const declined = makeAssistantTools({ intent: "initiative_decline", confidence: 0.9 });
  assert.equal((await declined.tools.classifySemanticIntent({
    text: "לא כרגע, נשאיר את זה לפעם אחרת",
    history: [{ role: "assistant", content: "רוצה שנתחיל לטפל בשלב הבא של הפרויקט?" }],
    apiKeys: ["test-key"]
  })).intent, "initiative_decline");
});
