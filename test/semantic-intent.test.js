"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createAssistantTools, createContextService } = require("../src/services/assistant");

function makeAssistantTools(modelReply, axiosClient = null) {
  const calls = [];
  const tools = createAssistantTools({
    axios: axiosClient || { get: async () => ({ data: {} }), post: async () => ({ data: {} }) },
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

test("contextual follow-up inherits an explicit previous web search", () => {
  const { tools } = makeAssistantTools({ intent: "none", confidence: 0.9 });
  const result = tools.detectContextualSearchIntent("ומה לגבי המחיר?", [
    { role: "user", content: "תחפש באינטרנט מידע על מכשיר X" },
    { role: "assistant", content: "מצאתי כמה מקורות על המכשיר." }
  ]);
  assert.equal(result.reason, "contextual_followup");
  assert.match(result.query, /מכשיר X/);
  assert.match(result.query, /המחיר/);
});

test("search follows naturally after an explicit web-search request", () => {
  const { tools } = makeAssistantTools({ intent: "none", confidence: 0.9 });
  const history = [
    { role: "user", content: "תחפש לי באינטרנט מידע על ג'מיני 3 החדש" },
    { role: "assistant", content: "מצאתי מידע על הדגם החדש." },
    { role: "user", content: "האם הוא טוב יותר מהגרסה הקודמת?" },
    { role: "assistant", content: "הנה ההבדלים העיקריים." }
  ];
  const result = tools.detectContextualSearchIntent("ומה המחיר שלו?", history);
  assert.equal(result.reason, "contextual_followup");
  assert.match(result.query, /ג'מיני 3 החדש/);
  assert.match(result.query, /המחיר שלו/);
});

test("current new-product questions are explicitly described as search-worthy", async () => {
  const { tools, calls } = makeAssistantTools({ intent: "search", confidence: 0.96, query: "Gemini 3 החדש" });
  const result = await tools.classifySemanticIntent({
    text: "תגיד איך זה ג'מיני 3 החדש?",
    apiKeys: ["test-key"]
  });
  assert.equal(result.intent, "search");
  assert.equal(calls.length, 1);
  assert.match(calls[0][1].contents[0].parts[0].text, /newly released\/current\/latest product/i);
});

test("contextual follow-up does not trigger without a preceding explicit search", () => {
  const { tools } = makeAssistantTools({ intent: "none", confidence: 0.9 });
  assert.equal(tools.detectContextualSearchIntent("ומה לגבי המחיר?", [
    { role: "user", content: "דיברנו על מכשיר X" },
    { role: "assistant", content: "נשמע מעניין." }
  ]), null);
});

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

test("ordinary conversation returns a spoken answer from the semantic request", async () => {
  const { tools, calls } = makeAssistantTools({
    intent: "none", confidence: 0.94, answer: "נשמע כמו רעיון טוב, אפשר להתחיל בצעד קטן."
  });
  const result = await tools.classifySemanticIntent({
    text: "מה דעתך על הרעיון הזה?",
    history: [{ role: "assistant", content: "דיברנו על פתיחת עסק קטן." }],
    apiKeys: ["test-key"],
    systemInstruction: "ענה בעברית טבעית וקצרה.",
    model: "test-smart"
  });
  assert.deepEqual(result, {
    intent: "none", confidence: 0.94, answer: "נשמע כמו רעיון טוב, אפשר להתחיל בצעד קטן."
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "test-smart");
  assert.equal(calls[0][1].systemInstruction.parts[0].text, "ענה בעברית טבעית וקצרה.");
});

test("general opinion questions stay in conversation even if Gemini mislabels them as search", async () => {
  for (const text of ["מה אתה אומר על המשחק GTA?", "מה דעתך על הרעיון הזה?", "What do you think about this game?"]) {
    const { tools } = makeAssistantTools({ intent: "search", confidence: 0.99, query: text });
    const result = await tools.classifySemanticIntent({ text, apiKeys: ["test-key"] });
    assert.equal(result.intent, "none", text);
    assert.equal(result.answer, "");
  }
});

test("clear factual lookup requests remain eligible for web search", async () => {
  const { tools } = makeAssistantTools({ intent: "search", confidence: 0.96, query: "דרישות המחשב העדכניות ל-GTA 6" });
  const result = await tools.classifySemanticIntent({
    text: "מה דרישות המחשב העדכניות ל-GTA 6?",
    apiKeys: ["test-key"]
  });
  assert.equal(result.intent, "search");
});

test("tool-backed task requests remain delegated to Action Mode", async () => {
  const { tools } = makeAssistantTools({ intent: "action_mode", confidence: 0.95, answer: "" });
  const result = await tools.classifySemanticIntent({
    text: "תוסיף לי משימה להתקשר לבנק מחר",
    apiKeys: ["test-key"]
  });
  assert.equal(result.intent, "action_mode");
  assert.equal(result.answer, undefined);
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

test("explicit web-search intent is recognized without broad generic check phrases", () => {
  const { tools } = makeAssistantTools({ intent: "none", confidence: 0.9 });
  assert.equal(tools.detectSearchIntent("תבדוק באינטרנט מי זכה בבחירות").reason, "explicit_request");
  assert.equal(tools.detectSearchIntent("אל תחפש באינטרנט"), null);
  assert.equal(tools.detectSearchIntent("תבדוק לי אם אני צודק"), null);
});

test("Tavily uses bearer authentication, fast search by default, and relevance-ranked unique sources", async () => {
  const previousKey = process.env.TAVILY_API_KEY;
  process.env.TAVILY_API_KEY = "test-tavily-key";
  const requests = [];
  const context = createContextService({
    axios: {
      post: async (url, payload, config) => {
        requests.push({ url, payload, config });
        return { data: { results: [
          { title: "Lower score", url: "https://same.example/a", content: "A", score: 0.4 },
          { title: "Best source", url: "https://best.example/b", content: "B", score: 0.9 },
          { title: "Duplicate domain", url: "https://same.example/c", content: "C", score: 0.8 },
          { title: "Third source", url: "https://third.example/d", content: "D", score: 0.7 }
        ] } };
      }
    },
    supabase: {},
    safeErrorMeta: () => ({}),
    rankSemanticMemories: () => [],
    callGeminiSimple: async () => ({}),
    fastModel: "test"
  });
  try {
    const results = await context.searchWithTavily("מי זכה בבחירות", 1500);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, "https://api.tavily.com/search");
    assert.equal(requests[0].config.headers.Authorization, "Bearer test-tavily-key");
    assert.equal(requests[0].payload.search_depth, "fast");
    assert.equal(requests[0].payload.max_results, 7);
    assert.deepEqual(results.map((row) => row.title), ["Best source", "Duplicate domain", "Third source"]);
  } finally {
    if (previousKey === undefined) delete process.env.TAVILY_API_KEY;
    else process.env.TAVILY_API_KEY = previousKey;
  }
});

test("Tavily can use advanced depth and news topic when explicitly requested", async () => {
  const previousKey = process.env.TAVILY_API_KEY;
  process.env.TAVILY_API_KEY = "test-tavily-key";
  let payload;
  const context = createContextService({
    axios: { post: async (_url, body) => { payload = body; return { data: { results: [] } }; } },
    supabase: {},
    safeErrorMeta: () => ({}),
    rankSemanticMemories: () => [],
    callGeminiSimple: async () => ({}),
    fastModel: "test"
  });
  try {
    await context.searchWithTavily("השוואה מעמיקה", 1500, { searchDepth: "advanced", topic: "news" });
    assert.equal(payload.search_depth, "advanced");
    assert.equal(payload.topic, "news");
  } finally {
    if (previousKey === undefined) delete process.env.TAVILY_API_KEY;
    else process.env.TAVILY_API_KEY = previousKey;
  }
});


test("English practice resolves Hebrew and English topic requests into a topic-specific course", () => {
  const { tools } = makeAssistantTools({ intent: "none", confidence: 0.9 });
  const colors = tools.resolvePracticeTopic("אני רוצה ללמוד על colors");
  assert.equal(colors.title, "צבעים");
  assert.match(colors.lessons[0], /שמות הצבעים/);
  const shopping = tools.resolvePracticeTopic("shopping");
  assert.equal(shopping.title, "קניות");
  assert.ok(shopping.lessons.length >= 3);
});

test("English practice restores selected topic and excludes progress metadata from mistake counts", () => {
  const { tools } = makeAssistantTools({ intent: "none", confidence: 0.9 });
  const state = tools.buildPracticeState({
    level: "A1", sessions: 3, lesson_index: 2,
    mistakes: { vocabulary: 4, articles: 1, __topic: "colors", __lesson_exercises: 2,
      __active: true,
      __history: [{ role: "user", content: "איך אומרים שלום?" }, { role: "assistant", content: "אומרים Hello – שלום." }],
      __recent_mistakes: [{ said: "blu", better: "blue", type: "pronunciation" }] }
  });
  assert.equal(state.topic, "colors");
  assert.equal(state.lessonIndex, 2);
  assert.deepEqual(state.mistakeCounts, { vocabulary: 4, articles: 1 });
  assert.equal(state.exercises, 2);
  assert.equal(state.recentMistakes.length, 1);
  assert.equal(state.active, true);
  assert.equal(state.history.length, 2);
  assert.equal(state.history[1].content, "אומרים Hello – שלום.");
  const saved = tools.serializePracticeProgress(state);
  assert.equal(saved.mistakes.__topic, "colors");
  assert.equal(saved.mistakes.__lesson_exercises, 2);
  assert.equal(saved.mistakes.__active, true);
  assert.equal(saved.mistakes.__history.length, 2);
  assert.equal(saved.mistakes.vocabulary, 4);
  const stopped = tools.serializePracticeProgress({ ...state, active: false });
  assert.equal(stopped.mistakes.__active, false);
});

test("English practice advances only after explicit mastery and at least two exercises", () => {
  const { tools } = makeAssistantTools({ intent: "none", confidence: 0.9 });
  const state = tools.buildPracticeState(null, "colors");
  state.exercises = 1;
  assert.equal(tools.advancePracticeLesson(state, true), false);
  state.exercises = 4;
  assert.equal(tools.advancePracticeLesson(state, false), false);
  assert.equal(tools.advancePracticeLesson(state, true), true);
  assert.equal(state.lessonIndex, 1);
  assert.equal(state.exercises, 0);
});

test("English tutor instructions enforce Hebrew-first teaching and contextual explanations", () => {
  const { tools } = makeAssistantTools({ intent: "none", confidence: 0.9 });
  const prompt = tools.buildPracticeInstruction({
    topic: "colors", lessonIndex: 0, level: "Pre-A1", exercises: 3,
    mistakeCounts: { vocabulary: 2 },
    recentMistakes: [{ said: "blu", better: "blue", type: "pronunciation" }]
  });
  assert.match(prompt, /NON-NEGOTIABLE LANGUAGE POLICY/);
  assert.match(prompt, /MUST be in Hebrew/);
  assert.match(prompt, /stranger vs acquaintance vs close friend/);
  assert.match(prompt, /answer it directly in Hebrew/);
  assert.match(prompt, /phrase is already English/i);
  assert.match(prompt, /Recent corrections to revisit/);
  assert.match(prompt, /every third genuine practice exercise/i);
  assert.match(prompt, /independent mastery/i);
});


test("English tutor maps greeting, close-friend and street topics to practical lessons", () => {
  const { tools } = makeAssistantTools({ intent: "none", confidence: 0.9 });
  assert.equal(tools.resolvePracticeTopic("greetings").title, "ברכות והיכרות");
  assert.equal(tools.resolvePracticeTopic("הלו").title, "ברכות והיכרות");
  assert.equal(tools.resolvePracticeTopic("hello").title, "ברכות והיכרות");
  assert.equal(tools.resolvePracticeTopic("חבר קרוב").title, "שיחות עם חברים");
  assert.equal(tools.resolvePracticeTopic("street").title, "שיחות עם אנשים ברחוב");
});

test("English tutor safely returns an empty Hebrew-fallback response for malformed model output", async () => {
  const { tools } = makeAssistantTools({}, {
    post: async () => ({ data: { candidates: [{ content: { parts: [{ text: "not valid json" }] } }] } })
  });
  const result = await tools.callPracticeTutor({
    key: "test-key", systemInstruction: "Hebrew", history: [], userText: "תגיד שלום"
  });
  assert.equal(result.reply, "");
  assert.equal(result.exercise, false);
  assert.equal(result.advance, false);
});

test("English tutor rejects English-only model replies for a Hebrew-first learner", async () => {
  const { tools } = makeAssistantTools({}, {
    post: async () => ({ data: { candidates: [{ content: { parts: [{ text: JSON.stringify({
      reply: "Hello, how are you?", level: "A1", exercise: true, advance: false, mistakes: [null]
    }) }] } }] } })
  });
  const result = await tools.callPracticeTutor({
    key: "test-key", systemInstruction: "Hebrew", history: [], userText: "תגיד הלו"
  });
  assert.equal(result.reply, "");
  assert.equal(result.level, null);
  assert.equal(result.exercise, false);
  assert.equal(result.advance, false);
  assert.equal(result.mistakes.length, 0);
});

test("English-only tutor output cannot advance a lesson or record valid-looking mistakes", async () => {
  const { tools } = makeAssistantTools({}, {
    post: async () => ({ data: { candidates: [{ content: { parts: [{ text: JSON.stringify({
      reply: "Hello, how are you?", level: "A2", exercise: true, advance: true,
      mistakes: [{ said: "I goes", better: "I go", type: "agreement" }]
    }) }] } }] } })
  });
  const result = await tools.callPracticeTutor({
    key: "test-key", systemInstruction: "Hebrew", history: [], userText: "תגיד הלו"
  });
  assert.deepEqual(result, { reply: "", level: null, advance: false, exercise: false, mistakes: [] });
});

test("English tutor does not count translations or clarifications as practice exercises", () => {
  const { tools } = makeAssistantTools({ intent: "none", confidence: 0.9 });
  const prompt = tools.buildPracticeInstruction({
    topic: "greetings", lessonIndex: 0, level: "Pre-A1", exercises: 1,
    mistakeCounts: {}, recentMistakes: []
  });
  assert.match(prompt, /"exercise":true or false/i);
  assert.match(prompt, /exercise=false for translations, clarification questions and side questions/i);
});

test("English course opening is Hebrew-first", () => {
  const { tools } = makeAssistantTools({ intent: "none", confidence: 0.9 });
  const opening = tools.buildPracticeOpening(tools.buildPracticeState(null, ""));
  assert.match(opening, /^שלום!/);
  assert.match(opening, /אסביר הכול בעברית/);
  assert.doesNotMatch(opening, /^Welcome|^Great choice/i);
});

test("English tutor supports practical street greetings and close-friend context", () => {
  const { tools } = makeAssistantTools({ intent: "none", confidence: 0.9 });
  const street = tools.resolvePracticeTopic("street");
  assert.equal(street.title, "שיחות עם אנשים ברחוב");
  assert.match(street.lessons.join(" "), /חבר קרוב/);
});
