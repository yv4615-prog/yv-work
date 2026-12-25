"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  normalizeMemoryText, rankConversationMemories, isVagueProjectReference, createExplicitProjectMemoryRecord, createProjectUpdateMemoryRecord, hasProjectUpdateSignal, classifyConversationTopic,
  resolveProjectReference, createProjectMemoryRecord, mergeProjectMemoryRecord, buildMemoryContextBrief, cosineSimilarity, rankSemanticMemories,
  shouldGenerateConversationTopicSummary, shouldUseSemanticRecall, parseInitiativeMarker, isProjectRecallQuestion,
  classifyInitiativeFeedback, buildInitiativeMarker, selectProactiveProject, detectRecurringIssue, detectExplicitPreferences, inferExplicitProjectStatus
} = require("../src/utils/conversation");

test("normalizes Hebrew final letters and punctuation", () => {
  assert.equal(normalizeMemoryText("הפרויקט, שלך!"), "הפרויקט שלכ");
  assert.equal(normalizeMemoryText("מלך"), "מלכ");
});

test("ranks a conversation whose question matches more query terms above an answer-only match", () => {
  const rows = [
    { id: 1, question: "שאלתי על משהו אחר", answer: "הפרויקט והאתר והשרת", created_at: "2026-12-01T00:00:00Z" },
    { id: 2, question: "איך מתקנים את הפרויקט באתר", answer: "בדקנו את השרת", created_at: "2026-11-20T00:00:00Z" }
  ];
  const ranked = rankConversationMemories(rows, ["פרויקט", "אתר", "שרת"], 2, Date.parse("2026-12-07T00:00:00Z"));
  assert.equal(ranked[0].id, 2);
});

test("does not return unrelated conversations", () => {
  const rows = [{ id: 1, question: "מזג האוויר בחיפה", answer: "יהיה נעים" }];
  assert.deepEqual(rankConversationMemories(rows, ["פרויקט", "קוד"], 5), []);
});

test("limits the number of returned memories", () => {
  const rows = Array.from({ length: 8 }, (_, id) => ({
    id, question: "הפרויקט והשרת", answer: "בדיקה", created_at: new Date().toISOString()
  }));
  assert.equal(rankConversationMemories(rows, ["פרויקט"], 3).length, 3);
});

test("semantic ranking finds related concepts without exact shared wording", () => {
  const rows = [
    { id: 1, question: "איך מתקנים תקלה בבוט", answer: "בדקנו את השרת" },
    { id: 2, question: "איזה מתכון להכין", answer: "עוגה בתנור" }
  ];
  assert.equal(rankConversationMemories(rows, ["בעיה במערכת"], 2)[0].id, 1);
});

test("recognizes vague references to a previously discussed project", () => {
  assert.equal(isVagueProjectReference("מה קרה עם הפרויקט שדיברנו עליו"), true);
});

test("resolves a single saved project for a vague follow-up", () => {
  const facts = [{ category: "projects", fact_key: "voice-bot", content: JSON.stringify({
    name: "בוט קולי לימות", summary: "שדרוג מערכת הבוט", aliases: ["ימות", "קולי"], status: "active"
  }) }];
  assert.equal(resolveProjectReference("מה קרה עם הפרויקט שדיברנו עליו", facts).project.name, "בוט קולי לימות");
});

test("returns ambiguity instead of guessing between multiple projects", () => {
  const facts = ["בוט קולי", "אפליקציית VR"].map((name, i) => ({
    category: "projects", fact_key: String(i), content: JSON.stringify({ name, summary: name, status: "active" })
  }));
  assert.equal(resolveProjectReference("מה קרה עם הפרויקט שדיברנו עליו", facts).status, "ambiguous");
});

test("creates project records only when the user explicitly mentions a project or system", () => {
  assert.equal(createProjectMemoryRecord("שלום מה נשמע", "שיחת חולין"), null);
  assert.ok(createProjectMemoryRecord("אני עובד על מערכת הבוט", "שדרוג מערכת הבוט"));
});

test("memory brief labels unknown status instead of inventing progress", () => {
  const brief = buildMemoryContextBrief({
    projectResolution: { status: "matched", project: { name: "בוט", summary: "שדרוג", status: "unknown", factKey: "bot" } }
  });
  assert.match(brief, /בוט/);
  assert.match(brief, /unknown/);
});

test("stores only allowed project status values and confirmed milestones", () => {
  const record = createProjectMemoryRecord("אני עובד על מערכת הבוט", "שדרוג בוט קולי", {
    name: "רוני",
    summary: "שדרוג בוט קולי",
    status: "active",
    milestones: ["נוסף חיפוש זיכרון"],
    next_step: "בדיקת שיחה אמיתית"
  });
  const saved = JSON.parse(record.content);
  assert.equal(saved.name, "רוני");
  assert.equal(saved.status, "active");
  assert.deepEqual(saved.milestones, ["נוסף חיפוש זיכרון"]);
  assert.equal(saved.nextStep, "בדיקת שיחה אמיתית");
});

test("does not trust unknown or unsupported project statuses", () => {
  const record = createProjectMemoryRecord("דיברנו על פרויקט חדש", "תכנון פרויקט", {
    name: "פרויקט חדש", status: "probably_done"
  });
  assert.equal(JSON.parse(record.content).status, "unknown");
});

test("computes cosine similarity and ranks vector memories", () => {
  const query = [1, 0, 0];
  const rows = [
    { content: JSON.stringify({ embedding: [0.9, 0.1, 0], summary: "שדרוג הבוט", question: "בדיקת מערכת" }) },
    { content: JSON.stringify({ embedding: [0, 1, 0], summary: "מזג אוויר", question: "תחזית" }) }
  ];
  assert.ok(cosineSimilarity(query, [1, 0, 0]) > 0.99);
  assert.equal(rankSemanticMemories(rows, query, 2, 0.58)[0].answer, "שדרוג הבוט");
  assert.equal(rankSemanticMemories(rows, query, 2, 0.58).length, 1);
});

test("ignores malformed or incompatible semantic vectors", () => {
  const rows = [{ content: "{bad json" }, { content: JSON.stringify({ embedding: [1, 0], summary: "bad dimensions" }) }];
  assert.deepEqual(rankSemanticMemories(rows, [1, 0, 0]), []);
});


test("memory enrichment skips casual and sensitive recorded requests", () => {
  assert.equal(shouldGenerateConversationTopicSummary("מה נשמע אחי"), false);
  assert.equal(shouldGenerateConversationTopicSummary("רציתי לדבר על בעיה רפואית"), false);
  assert.equal(shouldGenerateConversationTopicSummary("יש תקלה בשרת של הבוט"), true);
});
test("semantic recall runs only for history, project, and follow-up references", () => {
  assert.equal(shouldUseSemanticRecall("מה מזג האוויר היום"), false);
  assert.equal(shouldUseSemanticRecall("מה עם הטיפול הרפואי"), false);
  assert.equal(shouldUseSemanticRecall("מה קרה עם הפרויקט שדיברנו עליו"), true);
});
test("project memory merge preserves confirmed state and next step when the new summary is incomplete", () => {
  const old = [{ category:"projects", fact_key:"roni", updated_at:"2026-12-01T00:00:00Z", content:JSON.stringify({
    name:"רוני", summary:"שדרוג העוזר", aliases:["בוט קולי"], status:"active",
    nextStep:"לבדוק שיחה אמיתית", milestones:["נוסף זיכרון"], confidence:"high", updatedAt:"2026-12-01T00:00:00Z"
  }) }];
  const merged = mergeProjectMemoryRecord("אני ממשיך לעבוד על מערכת רוני", "שדרוג מערכת רוני", {
    name:"רוני", summary:"שדרוג מערכת רוני", status:"unknown", next_step:null
  }, old, new Date("2026-12-09T00:00:00Z"));
  const value = JSON.parse(merged.content);
  assert.equal(merged.factKey, "roni");
  assert.equal(value.status, "active");
  assert.equal(value.nextStep, "לבדוק שיחה אמיתית");
  assert.deepEqual(value.milestones, ["נוסף זיכרון"]);
});
test("project memory merge clears the next step only when completion is explicit", () => {
  const old = [{ category:"projects", fact_key:"roni", updated_at:"2026-12-01T00:00:00Z", content:JSON.stringify({
    name:"רוני", summary:"שדרוג", status:"active", nextStep:"לבדוק שיחה", updatedAt:"2026-12-01T00:00:00Z"
  }) }];
  const merged = mergeProjectMemoryRecord("סיימתי את פרויקט רוני", "פרויקט רוני הושלם", {
    name:"רוני", status:"completed", next_step:null
  }, old, new Date("2026-12-09T00:00:00Z"));
  assert.equal(JSON.parse(merged.content).status, "completed");
  assert.equal(JSON.parse(merged.content).nextStep, null);
});
test("initiative feedback is accepted only from short explicit yes/no answers", () => {
  assert.equal(classifyInitiativeFeedback("כן נמשיך"), "accepted");
  assert.equal(classifyInitiativeFeedback("לא כרגע"), "declined");
  assert.equal(classifyInitiativeFeedback("כן, אבל קודם תבדוק לי משהו"), null);
});
test("initiative marker parser accepts an already-parsed marker object", () => {
  const marker = { promptedAt:"2026-12-08T00:00:00Z", outcome:"declined", nextEligibleAt:"2027-01-07T00:00:00Z" };
  assert.deepEqual(parseInitiativeMarker(marker), marker);
});

test("music download wording is not mistaken for the sensitive topic religion", () => {
  const topic = classifyConversationTopic("יש תקלה בהורדת הקבצים בשרת", "");
  assert.equal(topic.sensitive, false);
  assert.equal(shouldGenerateConversationTopicSummary("יש תקלה בהורדת הקבצים בשרת"), true);
});

test("declining an initiative suppresses the same prompt for thirty days", () => {
  const now = Date.parse("2026-12-09T00:00:00Z");
  const marker = buildInitiativeMarker({ promptedAt:"2026-12-09T00:00:00Z" }, "declined", now);
  assert.equal(Date.parse(marker.nextEligibleAt)-now, 30*86400000);
});
test("proactive selector requires an active project with a confirmed next step and respects cooldown", () => {
  const now=Date.parse("2026-12-09T12:00:00Z");
  const projects=[{category:"projects",fact_key:"roni",updated_at:"2026-12-01T00:00:00Z",content:JSON.stringify({
    name:"רוני",status:"active",nextStep:"בדיקת הקלטה",confidence:"high",updatedAt:"2026-12-01T00:00:00Z"
  })}];
  assert.equal(selectProactiveProject(projects,[],now).name,"רוני");
  const declined=buildInitiativeMarker({promptedAt:"2026-12-08T00:00:00Z"},"declined",Date.parse("2026-12-08T00:00:00Z"));
  assert.equal(selectProactiveProject(projects,[{category:"initiative",fact_key:"project_roni",content:JSON.stringify(declined)}],now),null);
});


test("learning and personal goals become durable categories without extra model calls", () => {
  const learning = classifyConversationTopic("אני רוצה ללמוד אנגלית", "יעד: לימוד אנגלית");
  assert.equal(learning.category, "learning");
  assert.equal(learning.importance, 2);
  const goal = classifyConversationTopic("אני רוצה להציב לעצמי מטרה חדשה", "מטרה אישית");
  assert.equal(goal.category, "goal");
  assert.equal(goal.importance, 2);
});


test("recurring issue detector requires three similar, non-sensitive reports across multiple days", () => {
  const now=Date.parse("2026-12-09T12:00:00Z");
  const rows=[
    {question:"יש תקלה בהורדת הקבצים בשרת",created_at:"2026-12-01T12:00:00Z"},
    {question:"שוב יש בעיה בהורדת הקבצים בשרת",created_at:"2026-12-03T12:00:00Z"},
    {question:"השרת לא מצליח להוריד קבצים",created_at:"2026-12-05T12:00:00Z"}
  ];
  const result=detectRecurringIssue(rows,now);
  assert.ok(result);
  assert.ok(result.count>=3);
  assert.match(result.topic,/קובץ|קבצים|שרת|להוריד/);
  assert.equal(detectRecurringIssue(rows.slice(0,2),now),null);
  assert.equal(detectRecurringIssue(rows.map(row=>({...row,question:"יש בעיה רפואית"})),now),null);
});


test("server incidents remain issues rather than being stored as invented projects", () => {
  const topic = classifyConversationTopic("יש תקלה בשרת", "השרת לא מצליח לעבוד");
  assert.equal(topic.category, "issue");
  assert.equal(createProjectMemoryRecord("יש תקלה בשרת", "השרת לא מצליח לעבוד"), null);
});


test("a clear contextual completion updates the single matching project without guessing", () => {
  const facts = [{ category:"projects", fact_key:"roni", updated_at:"2026-12-01T00:00:00Z", content:JSON.stringify({
    name:"רוני", summary:"שדרוג העוזר", aliases:["בוט קולי"], status:"active",
    nextStep:"בדיקת שיחה אמיתית", updatedAt:"2026-12-01T00:00:00Z"
  }) }];
  assert.equal(isVagueProjectReference("סיימתי אותו"), true);
  assert.equal(resolveProjectReference("סיימתי אותו", facts).status, "matched");
  const merged = mergeProjectMemoryRecord("סיימתי אותו", "הפרויקט הושלם", {
    name:"רוני", status:"completed", next_step:null
  }, facts, new Date("2026-12-09T00:00:00Z"));
  assert.equal(JSON.parse(merged.content).status, "completed");
  assert.equal(JSON.parse(merged.content).nextStep, null);
});
test("a contextual completion does not update one project when several are possible", () => {
  const facts = ["רוני", "אפליקציית VR"].map((name,i)=>({
    category:"projects", fact_key:String(i), updated_at:"2026-12-01T00:00:00Z",
    content:JSON.stringify({name,summary:name,status:"active",nextStep:"צעד הבא",updatedAt:"2026-12-01T00:00:00Z"})
  }));
  assert.equal(resolveProjectReference("סיימתי אותו", facts).status, "ambiguous");
  assert.equal(mergeProjectMemoryRecord("סיימתי אותו", "הפרויקט הושלם", {
    name:"רוני", status:"completed", next_step:null
  }, facts), null);
});


test("initiative feedback tolerates punctuation added by speech transcription", () => {
  assert.equal(classifyInitiativeFeedback("כן, נמשיך."), "accepted");
  assert.equal(classifyInitiativeFeedback("לא כרגע."), "declined");
});


test("initiative preferences recognize both explicit opt-out and opt-in wording", () => {
  assert.equal(detectExplicitPreferences("אל תיזום").initiative, "off");
  assert.equal(detectExplicitPreferences("אל תזכיר פרויקטים").initiative, "off");
  assert.equal(detectExplicitPreferences("תיזום יותר").initiative, "on");
  assert.equal(detectExplicitPreferences("תציע לי יוזמות").initiative, "on");
});


test("accepted project context includes the exact confirmed next step in the model brief", () => {
  const brief = buildMemoryContextBrief({
    projectResolution: { status:"matched", project: {
      name:"רוני", status:"active", summary:"שדרוג העוזר", nextStep:"בדיקת הקלטה אמיתית"
    }}
  });
  assert.match(brief, /בדיקת הקלטה אמיתית/);
  assert.match(brief, /הצעד הבא שאושר/);
});
test("affirmative spoken responses with a short lead-in are recognized", () => {
  assert.equal(classifyInitiativeFeedback("כן, בוא נמשיך."), "accepted");
  assert.equal(classifyInitiativeFeedback("יאללה נתקדם"), "accepted");
});


test("explicit project lifecycle language updates status without relying on Gemini extraction", () => {
  assert.equal(inferExplicitProjectStatus("סיימתי אותו"), null);
  assert.equal(inferExplicitProjectStatus("סיימתי את פרויקט רוני"), "completed");
  assert.equal(inferExplicitProjectStatus("כמעט סיימתי את פרויקט רוני"), "unknown");
  assert.equal(inferExplicitProjectStatus("המערכת מוכנה אבל נשאר רק לבדוק"), "unknown");
  assert.equal(inferExplicitProjectStatus("לא סיימתי את פרויקט רוני"), "unknown");
  assert.equal(inferExplicitProjectStatus("אני לא ממשיך כרגע בפרויקט רוני"), "paused");
  assert.equal(inferExplicitProjectStatus("חזרתי לעבוד על הפרויקט"), "active");
});
test("explicit completion can update a known project even when the summary model returns no project object", () => {
  const facts = [{ category:"projects", fact_key:"roni", updated_at:"2026-12-01T00:00:00Z", content:JSON.stringify({
    name:"רוני", summary:"שדרוג העוזר", status:"active", nextStep:"בדיקת הקלטה", updatedAt:"2026-12-01T00:00:00Z"
  }) }];
  const completed = mergeProjectMemoryRecord("סיימתי את פרויקט רוני", "הפרויקט הושלם", null, facts);
  assert.equal(JSON.parse(completed.content).status, "completed");
  assert.equal(JSON.parse(completed.content).nextStep, null);
  const notCompleted = mergeProjectMemoryRecord("לא סיימתי את פרויקט רוני", "המשתמש עדיין עובד", {
    name:"רוני", status:"completed", next_step:null
  }, facts);
  assert.equal(JSON.parse(notCompleted.content).status, "active");
  assert.equal(JSON.parse(notCompleted.content).nextStep, "בדיקת הקלטה");
});


test("sensitive religious and political recordings are excluded from proactive memory", () => {
  assert.equal(classifyConversationTopic("יש לי שאלה על ההלכה", "").sensitive, true);
  assert.equal(classifyConversationTopic("אני רוצה לדבר על הבחירות", "").sensitive, true);
  assert.equal(shouldGenerateConversationTopicSummary("יש לי שאלה על ההלכה"), false);
  assert.equal(shouldUseSemanticRecall("מה דיברנו על הפוליטיקה"), false);
});


test("explicit project statements are saved without depending on a Gemini summary", () => {
  const record = createExplicitProjectMemoryRecord("אני עובד על פרויקט חדש של מערכת לניהול לקוחות");
  assert.ok(record);
  assert.equal(record.name, "מערכת לניהול לקוחות");
  assert.equal(JSON.parse(record.content).status, "active");
  assert.match(JSON.parse(record.content).summary, /מערכת לניהול לקוחות/);
});

test("explicit project extraction supports building and development statements", () => {
  assert.equal(createExplicitProjectMemoryRecord("אני בונה אפליקציה לניהול מלאי")?.name, "אפליקציה לניהול מלאי");
  assert.equal(createExplicitProjectMemoryRecord("התחלתי לעבוד על מערכת CRM")?.name, "מערכת CRM");
});

test("explicit project extraction rejects uncertainty, negation, and sensitive topics", () => {
  assert.equal(createExplicitProjectMemoryRecord("אולי אני אעבוד על מערכת לניהול לקוחות"), null);
  assert.equal(createExplicitProjectMemoryRecord("אני לא עובד על מערכת לניהול לקוחות"), null);
  assert.equal(createExplicitProjectMemoryRecord("אני עובד על מערכת לטיפול רפואי"), null);
});


test("recognizes project constraints as durable memory signals without a project-name keyword", () => {
  assert.equal(hasProjectUpdateSignal("חשוב לי שיהיה זול וטוב"), true);
  assert.equal(shouldGenerateConversationTopicSummary("חשוב לי שיהיה זול וטוב"), true);
  assert.equal(classifyConversationTopic("חשוב לי שיהיה זול וטוב", "").category, "project");
});

test("stores an explicit cost-and-quality constraint on the single active project", () => {
  const facts = [{ category:"projects", fact_key:"crm", updated_at:"2026-12-09T00:00:00Z", content:JSON.stringify({
    version:2, name:"מערכת לניהול לקוחות", summary:"פיתוח מערכת CRM", status:"active",
    aliases:["CRM"], milestones:["אפיון ראשוני"], updatedAt:"2026-12-09T00:00:00Z"
  }) }];
  const record = createProjectUpdateMemoryRecord("חשוב לי שיהיה זול וטוב", facts, new Date("2026-12-09T01:00:00Z"));
  assert.ok(record);
  assert.equal(record.factKey, "crm");
  assert.equal(record.kind, "constraint");
  const saved = JSON.parse(record.content);
  assert.ok(saved.constraints.some(x => /זול וטוב/.test(x)));
  assert.deepEqual(saved.milestones, ["אפיון ראשוני"]);
});

test("does not guess which project receives a constraint when multiple active projects exist", () => {
  const facts = ["מערכת CRM", "אפליקציית VR"].map((name,i)=>({
    category:"projects", fact_key:String(i), updated_at:"2026-12-09T00:00:00Z",
    content:JSON.stringify({name,summary:name,status:"active",updatedAt:"2026-12-09T00:00:00Z"})
  }));
  assert.equal(createProjectUpdateMemoryRecord("חשוב לי שיהיה זול וטוב", facts), null);
});

test("stores decisions, completed milestones and next steps in separate project fields", () => {
  const facts = [{ category:"projects", fact_key:"crm", updated_at:"2026-12-09T00:00:00Z", content:JSON.stringify({
    name:"מערכת CRM", summary:"מערכת לניהול לקוחות", status:"active", aliases:["CRM"],
    constraints:["זול ואיכותי"], decisions:[], milestones:[], updatedAt:"2026-12-09T00:00:00Z"
  }) }];
  const decision = createProjectUpdateMemoryRecord("החלטנו להשתמש בפתרון פשוט בלי עלויות מיותרות", facts);
  assert.ok(JSON.parse(decision.content).decisions.length === 1);
  const milestone = createProjectUpdateMemoryRecord("סיימנו את שלב ההתחברות", facts);
  assert.ok(JSON.parse(milestone.content).milestones.length === 1);
  const next = createProjectUpdateMemoryRecord("השלב הבא הוא לבדוק את המערכת עם לקוחות", facts);
  assert.match(JSON.parse(next.content).nextStep, /לבדוק את המערכת/);
});

test("project context brief includes constraints, decisions and milestones", () => {
  const brief = buildMemoryContextBrief({
    projectResolution:{status:"matched",project:{
      name:"CRM",summary:"מערכת לקוחות",status:"active",
      constraints:["עלות נמוכה לצד איכות גבוהה"],decisions:["להשתמש בפתרון פשוט"],
      milestones:["הושלם מסך הכניסה"],nextStep:"בדיקת משתמשים"
    }}
  });
  assert.match(brief,/עלות נמוכה לצד איכות גבוהה/);
  assert.match(brief,/להשתמש בפתרון פשוט/);
  assert.match(brief,/הושלם מסך הכניסה/);
  assert.match(brief,/בדיקת משתמשים/);
});


test("rejects uncertain, negated and unfinished project updates", () => {
  const facts=[{category:"projects",fact_key:"crm",content:JSON.stringify({
    name:"מערכת CRM",summary:"מערכת לניהול לקוחות",status:"active"
  })}];
  assert.equal(hasProjectUpdateSignal("אולי חשוב לי שיהיה זול וטוב"),false);
  assert.equal(hasProjectUpdateSignal("לא חשוב לי שיהיה זול וטוב"),false);
  assert.equal(hasProjectUpdateSignal("לא החלטנו להשתמש בפתרון הזה"),false);
  assert.equal(createProjectUpdateMemoryRecord("אולי חשוב לי שיהיה זול וטוב",facts),null);
  assert.equal(createProjectUpdateMemoryRecord("לא חשוב לי שיהיה זול וטוב",facts),null);
  assert.equal(createProjectUpdateMemoryRecord("לא החלטנו להשתמש בפתרון הזה",facts),null);
  assert.equal(createProjectUpdateMemoryRecord("עדיין לא סיימנו את שלב ההתחברות",facts),null);
});

test("project details remain available in the general memory brief", () => {
  const brief=buildMemoryContextBrief({facts:[{category:"projects",fact_key:"crm",content:JSON.stringify({
    name:"מערכת CRM",summary:"מערכת לקוחות",status:"active",
    constraints:["זול ואיכותי"],decisions:["פתרון פשוט"],milestones:["מסך כניסה הושלם"],
    nextStep:"בדיקת לקוחות"
  })}]});
  assert.match(brief,/זול ואיכותי/);
  assert.match(brief,/פתרון פשוט/);
  assert.match(brief,/מסך כניסה הושלם/);
  assert.match(brief,/בדיקת לקוחות/);
});


test("attaches a constraint to the recently discussed project when older active projects are clearly stale", () => {
  const facts=[
    {category:"projects",fact_key:"new",updated_at:"2026-12-09T01:30:00Z",content:JSON.stringify({
      name:"מערכת CRM",summary:"מערכת לניהול לקוחות",status:"active",updatedAt:"2026-12-09T01:30:00Z"
    })},
    {category:"projects",fact_key:"old",updated_at:"2026-12-08T10:00:00Z",content:JSON.stringify({
      name:"אפליקציית VR",summary:"פרויקט VR",status:"active",updatedAt:"2026-12-08T10:00:00Z"
    })}
  ];
  const record=createProjectUpdateMemoryRecord("חשוב לי שיהיה זול וטוב",facts,new Date("2026-12-09T01:40:00Z"));
  assert.equal(record.factKey,"new");
});

test("does not use recency to guess between projects that were both updated recently", () => {
  const facts=["מערכת CRM","אפליקציית VR"].map((name,i)=>({
    category:"projects",fact_key:String(i),updated_at:i?"2026-12-09T01:35:00Z":"2026-12-09T01:30:00Z",
    content:JSON.stringify({name,summary:name,status:"active",updatedAt:i?"2026-12-09T01:35:00Z":"2026-12-09T01:30:00Z"})
  }));
  assert.equal(createProjectUpdateMemoryRecord("חשוב לי שיהיה זול וטוב",facts,new Date("2026-12-09T01:40:00Z")),null);
});

test("project merges preserve existing constraints and decisions when later summaries omit them", () => {
  const old=[{category:"projects",fact_key:"crm",updated_at:"2026-12-08T00:00:00Z",content:JSON.stringify({
    name:"מערכת CRM",summary:"מערכת לניהול לקוחות",status:"active",
    constraints:["זול ואיכותי"],decisions:["פתרון פשוט"],milestones:["מסך כניסה הושלם"],
    updatedAt:"2026-12-08T00:00:00Z"
  })}];
  const merged=mergeProjectMemoryRecord("אני ממשיך לעבוד על מערכת CRM","עדכון קצר",{
    name:"מערכת CRM",summary:"המשך פיתוח",status:"unknown"
  },old,new Date("2026-12-09T00:00:00Z"));
  const value=JSON.parse(merged.content);
  assert.deepEqual(value.constraints,["זול ואיכותי"]);
  assert.deepEqual(value.decisions,["פתרון פשוט"]);
  assert.deepEqual(value.milestones,["מסך כניסה הושלם"]);
});


test("does not treat a future milestone as already completed", () => {
  assert.equal(hasProjectUpdateSignal("אבן הדרך הבאה תהיה חיבור התשלומים"),false);
  assert.equal(hasProjectUpdateSignal("אבן הדרך הושלמה בהצלחה"),true);
});

test("rejects negative milestone and decision statements", () => {
  assert.equal(hasProjectUpdateSignal("המערכת עדיין לא הושלמה"),false);
  assert.equal(hasProjectUpdateSignal("עוד לא סיימנו את שלב ההתחברות"),false);
  assert.equal(hasProjectUpdateSignal("לא הוחלט להשתמש בפתרון הזה"),false);
  assert.equal(hasProjectUpdateSignal("לא עלה לאוויר"),false);
});


test("recognizes a project declared with the natural spoken phrase 'אני עובד כאן פרויקט חדש של'", () => {
  const record = createExplicitProjectMemoryRecord("אני עובד כאן פרויקט חדש של מערכת לניהול לקוחות");
  assert.ok(record);
  assert.equal(record.name, "מערכת לניהול לקוחות");
  assert.equal(JSON.parse(record.content).status, "active");
});

test("does not create a fake project from a question that asks to recall project requirements", () => {
  const question = "מה הדרישות שקבענו לפרויקט מערכת ניהול לקוחות?";
  assert.equal(isProjectRecallQuestion(question), true);
  assert.equal(createProjectMemoryRecord(question, "חיפוש שיחה קודמת על פרויקט שלא נמצאה"), null);
  assert.equal(mergeProjectMemoryRecord(question, "חיפוש שיחה קודמת על פרויקט שלא נמצאה"), null);
});

test("stores a spoken constraint with a conversational lead-in on the active project", () => {
  const facts = [{category:"projects",fact_key:"crm",updated_at:"2026-12-09T00:00:00Z",content:JSON.stringify({
    name:"מערכת לניהול לקוחות",summary:"מערכת CRM",status:"active",updatedAt:"2026-12-09T00:00:00Z"
  })}];
  const record = createProjectUpdateMemoryRecord("אז חשוב לי שיהיה זול וטוב", facts, new Date("2026-12-09T01:00:00Z"));
  assert.ok(record);
  assert.equal(record.factKey, "crm");
  assert.equal(record.kind, "constraint");
  assert.equal(JSON.parse(record.content).constraints.at(-1), "יהיה זול וטוב");
});
