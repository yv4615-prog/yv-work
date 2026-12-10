"use strict";

const DAY = 86400000;
const SENSITIVE = /(?:בריאות|רפוא|מחלה|תרופה|טיפול נפשי|דיכאון|חרדה|התאבד|פגיעה עצמית|משפחה|זוגיות|גירושין|עורך דין|משפט|חוב|פשיטת רגל|חשבון בנק|סיסמה|קוד אימות|(?<![א-ת])דת(?![א-ת])|הלכה|רבנות|מפלגה|פוליט|בחירות|הצבעה|נטייה מינית|זהות מגדרית|מיניות|עבירה פלילית|מעצר|הרשעה|ועד עובדים|איגוד מקצועי|גזע|אתניות|מוצא|גזענות)/i;
const HIGH_SIGNAL = /(?:פרויקט|מערכת|בוט|אפליקציה|אתר|פיתוח|תקלה|בעיה|באג|שגיאה|לא עובד|לא מצליח|לא מצליחה|נכשל|נתקע|נופל|תיקון|החלטה|משימה|דדליין|להזכיר|תזכיר|לחזור לזה|נמשיך|מעקב|התקדמות)/i;
const EXPLICIT_FOLLOW_UP = /(?:תזכיר לי|תחזור אלי|נבדוק שוב|נדבר על זה בהמשך|תזכור את זה|תזכיר לי לבדוק|תשאל אותי בהמשך)/i;

// Cheap deterministic gates keep routine/sensitive recordings away from extra Gemini calls.
function classifyProjectUpdateKind(question) {
 const q=normalizeInteractionText(question);
 if(!q||SENSITIVE.test(q))return null;
 if(/(?:^| )(?:אולי|מתלבט|מתלבטת|לא בטוח|לא בטוחה|לא חשוב לי|לא חשוב לנו|לא החלטנו|לא החלטתי|לא הוחלט|לא בחרנו|לא סיכמנו|לא סיימנו|לא השלמנו|לא הושלמ[א-ת]?|לא בוצע|לא הוספנו|לא הטמענו|לא עברנו לשלב|לא עלה לאוויר|עוד לא|עדיין לא|כמעט)(?: |$)/.test(q))return null;
 if(/(?:סיימנו|השלמנו|הגענו לשלב|עברנו לשלב|בוצע בהצלחה|הושלמ|הוספנו|הטמענו|עלה לאוויר|עבר לפרודקשנ)/.test(q))return "milestone";
 if(/(?:החלטנו|החלטתי|סיכמנו|בחרנו|הבחירה היא|נלך על|הוחלט ש)/.test(q))return "decision";
 if(/(?:הצעד הבא|השלב הבא|המשימה הבאה|צריך עכשיו|נשאר לנו|מכאן צריך)/.test(q))return "nextStep";
 if(/(?:חשוב לי|חשוב לנו|הדרישה שלי|הדרישות שלנו|תנאי חשוב|העיקר שיהיה|אני רוצה ש(?:זה|המערכת|הפרויקט|הפתרון)? ?(?:יהיה|תהיה|יהיו)|לא רוצה ש(?:זה|המערכת|הפרויקט)? ?(?:יהיה|תהיה|יהיו)|עדיף שיהיה|חייב להיות|חייבת להיות|צריך להיות|צריכה להיות|זול וטוב|זולה ואיכותית|עלות נמוכה|בלי הוצאות מיותרות|בתקציב נמוך)/.test(q))return "constraint";
 return null;
}
function hasProjectUpdateSignal(question) {
 return Boolean(classifyProjectUpdateKind(question));
}
function shouldGenerateConversationTopicSummary(question) {
 const q=String(question||"").trim();
 if(q.length<8||SENSITIVE.test(q))return false;
 return HIGH_SIGNAL.test(q)||EXPLICIT_FOLLOW_UP.test(q)||isVagueProjectReference(q)
  ||hasProjectUpdateSignal(q)
  ||/(?:ללמוד|לומד|לומדת|לימוד|תרגול|קורס|יעד|מטרה|תוכנית|תכנית)/i.test(q);
}
function shouldUseSemanticRecall(question) {
 const q=String(question||"").trim();
 if(q.length<5||SENSITIVE.test(q))return false;
 return /(?:זוכר|דיברנו|היה לנו שיחה|שיחה על|תזכיר לי|בנוגע ל|מה דיברנו|מה סיכמנו|איפה עצרנו|מה קרה עם|מה עם|איך מתקדם|נמשיך את)/i.test(q)
  ||isVagueProjectReference(q)
  ||hasProjectUpdateSignal(q)
  ||/(?:פרויקט|מערכת|בוט|אפליקציה|אתר|פיתוח|שרת|קוד|תקלה|בעיה|באג|שגיאה|לא עובד|נכשל|תיקון|החלטה|משימה|דדליין|מעקב|התקדמות|ללמוד|לומד|לימוד|תרגול)/i.test(q);
}
function normalizeInteractionText(value) {
 return String(value||"").replace(/[\u0591-\u05C7]/g,"").replace(/ם/g,"מ").replace(/ן/g,"נ").replace(/ץ/g,"צ").replace(/ף/g,"פ").replace(/ך/g,"כ").toLowerCase().replace(/\s+/g," ").trim();
}
function classifyConversationTopic(question,summary="") {
 const q=String(question||"").trim(), combined=q+" "+String(summary||"").trim();
 const sensitive=SENSITIVE.test(combined), explicitFollowUp=EXPLICIT_FOLLOW_UP.test(q);
 const project=/(?:פרויקט|מערכת|בוט|אפליקציה|אתר|פיתוח|אינטגרציה|אוטומציה)/i.test(combined)||hasProjectUpdateSignal(q);
 const issue=/(?:תקלה|בעיה|באג|שגיאה|לא עובד|לא מצליח|לא מצליחה|נכשל|נתקע|נופל|תיקון)/i.test(combined);
 const task=/(?:משימה|דדליין|להזכיר|תזכיר|מעקב)/i.test(q);
 const learning=/(?:ללמוד|לומד|לומדת|לימוד|תרגול|קורס)/i.test(combined);
 const goal=/(?:יעד|מטרה|תוכנית|תכנית)/i.test(combined);
 const importance=sensitive?0:explicitFollowUp?3:(project||issue||task||learning||goal?2:HIGH_SIGNAL.test(combined)?1:0);
 const category=sensitive?"sensitive":project?"project":issue?"issue":task?"task":learning?"learning":goal?"goal":importance?"topic":"casual";
 return {version:1,importance,category,sensitive,explicitFollowUp,updatedAt:new Date().toISOString()};
}
function shouldMentionPreviousTopic({summary,policy,updatedAt,lastPromptAt,now=Date.now()}={}) {
 const text=String(summary||"").trim();
 if(!text||text==="NONE"||!policy||typeof policy!=="object")return {mention:false,reason:"missing_policy"};
 if(policy.sensitive||policy.category==="sensitive")return {mention:false,reason:"sensitive"};
 if((Number(policy.importance)||0)<2)return {mention:false,reason:"low_importance"};
 const age=updatedAt?now-Date.parse(updatedAt):Infinity,maxAge=policy.explicitFollowUp?30*DAY:7*DAY;
 if(!Number.isFinite(age)||age<0||age>maxAge)return {mention:false,reason:"stale"};
 const cooldown=policy.explicitFollowUp?3*DAY:5*DAY,lastAge=lastPromptAt?now-Date.parse(lastPromptAt):Infinity;
 if(Number.isFinite(lastAge)&&lastAge>=0&&lastAge<cooldown)return {mention:false,reason:"cooldown"};
 return {mention:true,reason:policy.explicitFollowUp?"requested_follow_up":"important_recent_topic"};
}
function detectExplicitPreferences(input) {
 const text=normalizeInteractionText(input),updates={};
 if(/(?:דבר|תדבר|תענה) (?:איתי )?(?:כמו חבר|בגובה העיני|בצורה חברית)|בלי רשמיות|יותר חברי/.test(text))updates.tone="friendly";
 else if(/(?:דבר|תדבר|תענה) (?:בצורה )?(?:רשמית|מקצועית)|בלי סלנג|שפה מקצועית/.test(text))updates.tone="professional";
 if(/(?:אל תשאל|בלי שאלות בסוף|אל תסיים בשאלה|לא צריך לשאול בסוף)/.test(text))updates.followUp="minimal";
 else if(/(?:תשאל אותי שאלות|תציע לי להמשיך|תמיד תציע המשך)/.test(text))updates.followUp="proactive";
 if(/(?:תענה (?:לי )?בקצרה|תשובות קצרות|בלי חפירות|קצר ולענין)/.test(text))updates.responseStyle="concise";
 else if(/(?:תפרט יותר|תענה (?:לי )?בהרחבה|תשובות מפורטות|תסביר לעומק)/.test(text))updates.responseStyle="detailed";
 if(/(?:אל תיזומ|אל תיזמי|תפסיק ליזומ|בלי יוזמות|אל תציע (?:לי )?יוזמות|אל תעלה נושאימ מיוזמתכ|אל תזכיר פרויקטימ)/.test(text))updates.initiative="off";
 else if(/(?:תיזומ יותר|תציע לי יוזמות|תזכיר לי פרויקטימ|תחזיר אותי לפרויקטימ|תציע לי להמשיכ בפרויקטימ)/.test(text))updates.initiative="on";
 return updates;
}
function greetingFor({hour=new Date().getHours(),name="",returning=false,random=Math.random}={}) {
 const period=hour>=5&&hour<12?"בוקר טוב":hour>=12&&hour<17?"צהריים טובים":hour>=17&&hour<22?"ערב טוב":"לילה טוב",suffix=name?" "+name:"";
 const choices=returning?["היי"+suffix+", מה קורה?","אהלן"+suffix+", מה נשמע?","טוב לשמוע ממך"+suffix+", מה העניינים?","היי"+suffix+", איך הולך?","מה נשמע"+suffix+"?"]:["שלום, נעים להכיר. אני רוני. איך אפשר לעזור?","היי, אני רוני. במה אוכל לעזור?",period+", איך אפשר לעזור לך?"];
 return choices[Math.min(choices.length-1,Math.max(0,Math.floor(random()*choices.length)))];
}

const STOP = new Set(["אתה","את","אני","אנחנו","הוא","היא","זה","זאת","שלי","שלך","מה","איך","למה","מתי","איפה","מי","האם","אפשר","תגיד","תזכיר","לי","היה","היתה","היו","יש","אין","עם","על","של","אם","דיברנו","שיחה","שיחות","קודם","קודמת","הפרויקט","המערכת","הבוט","הזה"]);
const GROUPS = [
 ["פרויקט","מערכת","בוט","אפליקציה","אתר","פיתוח","קוד","תוכנה","מיזם"],
 ["תקלה","בעיה","באג","שגיאה","נכשל","לא עובד","תיקון"],
 ["פריסה","render","deploy","העלאה","שרת","production"],
 ["זיכרון","היסטוריה","שיחה","דיברנו","הקשר","זוכר"],
 ["שיר","מוזיקה","הורדה","youtube","yt-dlp","פלייליסט"]
];
function normalizeMemoryText(v) {
 return String(v||"").replace(/[\u0591-\u05C7]/g,"").replace(/ם/g,"מ").replace(/ן/g,"נ").replace(/ץ/g,"צ").replace(/ף/g,"פ").replace(/ך/g,"כ").toLowerCase().replace(/[^\u0590-\u05FFa-z0-9\s]/gi," ").replace(/\s+/g," ").trim();
}
function tokenize(v) {
 return normalizeMemoryText(v).split(" ").filter(Boolean).flatMap(w=>{
  const out=[w]; let c=w;
  for(let i=0;i<2&&c.length>3&&/^[והבכלמש]/.test(c);i++){c=c.slice(1);out.push(c);}
  return out;
 });
}
function expandSemanticTokens(tokens) {
 const out=new Set(tokens);
 for(const group of GROUPS) if(group.some(x=>out.has(normalizeMemoryText(x)))) group.forEach(x=>out.add(normalizeMemoryText(x)));
 return [...out];
}
function rankConversationMemories(rows, keywords=[], limit=5, now=Date.now()) {
 if(!Array.isArray(rows)||!rows.length)return [];
 const raw=[...new Set((Array.isArray(keywords)?keywords:[]).flatMap(tokenize))].filter(x=>x.length>=2&&!STOP.has(x));
 const all=expandSemanticTokens(raw).slice(0,28); if(!all.length)return [];
 return rows.map(row=>{
  const q=tokenize(row?.question),a=tokenize(row?.answer),set=new Set([...q,...a]);
  const direct=raw.filter(x=>set.has(x)).length,semantic=all.filter(x=>set.has(x)).length;
  if(!direct&&!semantic)return null;
  const qmatch=raw.filter(x=>q.includes(x)).length;
  const age=row?.created_at?Math.max(0,now-Date.parse(row.created_at)):Infinity;
  const recency=Math.max(0,1-(age/86400000)/120);
  return {row,direct,qmatch,score:direct/Math.max(raw.length,1)*2.2+semantic/all.length*.75+qmatch/Math.max(raw.length,1)*.65+recency*.16};
 }).filter(Boolean).sort((a,b)=>b.score-a.score||b.direct-a.direct||b.qmatch-a.qmatch).slice(0,Math.min(Math.max(Number(limit)||5,1),12)).map(x=>x.row);
}
function isVagueProjectReference(v) {
 const s=normalizeMemoryText(v);
 return /(?:מה קרה עם|מה עם|איפה עומד|איפה עצרנו|מה המצב של|איך מתקדם|תמשיך את|נמשיך את|הפרויקט שדיברנו|המערכת שדיברנו|הבוט שדיברנו|מה סיכמנו לגבי|מה החלטנו לגבי|סיימתי אותו|סיימתי את זה|השלמתי אותו|השלמתי את זה|לא ממשיכ כרגע|חזרתי לעבוד על הפרויקט)/.test(s)||/^(?:ומה עם זה|מה עם זה|תמשיך|נמשיך|איפה היינו)$/.test(s);
}
function parseProjectFact(f) {
 try {const x=JSON.parse(String(f?.content||""));return x&&typeof x==="object"&&x.name?{...x,factKey:f.fact_key,updatedAt:f.updated_at||x.updatedAt||null}:null;}catch(_){return null;}
}
function resolveProjectReference(query,facts=[],now=Date.now()) {
 const projects=(Array.isArray(facts)?facts:[]).map(parseProjectFact).filter(Boolean);
 if(!projects.length)return {status:"none",project:null,candidates:[]};
 const qt=new Set(tokenize(query).filter(x=>x.length>1&&!STOP.has(x)));
 const ranked=projects.map(p=>{
  const pt=new Set(tokenize([p.name,p.summary,...(p.aliases||[]),...(p.constraints||[]),...(p.decisions||[]),...(p.milestones||[])].join(" ")));
  const overlap=[...qt].filter(x=>pt.has(x)).length;
  const age=p.updatedAt?Math.max(0,(now-Date.parse(p.updatedAt))/86400000):365;
  return {p,overlap,score:overlap*2+Math.max(0,1-age/90)*.35+(p.status==="active"?.25:0)};
 }).sort((a,b)=>b.score-a.score);
 const top=ranked[0],vague=isVagueProjectReference(query);
 if(vague&&projects.length===1)return {status:"matched",project:top.p,candidates:[top.p]};
 if(vague&&projects.length>1) {
  if(top.score>=1.35&&top.score-ranked[1].score>=.9)return {status:"matched",project:top.p,candidates:[top.p]};
  return {status:"ambiguous",project:null,candidates:ranked.slice(0,3).map(x=>x.p)};
 }
 if(top.overlap>0&&top.score>=2.2) {
  if(ranked[1]&&top.score-ranked[1].score<.45)return {status:"ambiguous",project:null,candidates:ranked.slice(0,3).map(x=>x.p)};
  return {status:"matched",project:top.p,candidates:[top.p]};
 }
 return {status:"none",project:null,candidates:[]};
}
function isProjectRecallQuestion(question) {
 const q=normalizeInteractionText(question);
 return /^(?:איזה פרויקט סיפרתי|על איזה פרויקט סיפרתי|מה הדרישות|מה אמרתי לך|מה סיכמנו|מה החלטנו|מה הפרויקט שדיברנו|זוכר על איזה פרויקט|תזכיר לי על איזה פרויקט|דיברנו על איזה פרויקט|מה דיברנו|איפה עצרנו)(?: |$)/.test(q)
  ||/^(?:איזה פרויקט|על איזה פרויקט)(?:[?.! ]|$)/.test(q);
}

function createProjectMemoryRecord(question,summary,structured=null,now=new Date()) {
 const q=String(question||"").trim(),s=String(summary||"").trim();
 if(isProjectRecallQuestion(q))return null;
 if(!s||s==="NONE"||!/(פרויקט|מערכת|בוט|אפליקציה|אתר|פיתוח|אינטגרציה|אוטומציה)/i.test(q))return null;
 const safe=structured&&typeof structured==="object"?structured:{};
 const name=String(safe.name||s).trim().slice(0,100);
 const key=normalizeMemoryText(name).split(" ").filter(Boolean).slice(0,5).join("-").slice(0,64);
 if(!key)return null;
 const allowed=["active","paused","completed","unknown"];
 const explicitStatus=allowed.includes(safe.status)?safe.status:"unknown";
 const aliases=[...new Set([...(Array.isArray(safe.aliases)?safe.aliases:[]),...tokenize(q).filter(x=>x.length>=3&&!STOP.has(x))].map(x=>String(x).slice(0,50)))].slice(0,16);
 const milestones=(Array.isArray(safe.milestones)?safe.milestones:[]).map(x=>String(x).trim().slice(0,120)).filter(Boolean).slice(-10);
 const constraints=(Array.isArray(safe.constraints)?safe.constraints:[]).map(x=>String(x).trim().slice(0,140)).filter(Boolean).slice(-10);
 const decisions=(Array.isArray(safe.decisions)?safe.decisions:[]).map(x=>String(x).trim().slice(0,140)).filter(Boolean).slice(-10);
 const nextStep=String(safe.next_step||"").trim().slice(0,160)||null;
 return {factKey:key,content:JSON.stringify({version:3,name,summary:String(safe.summary||s).slice(0,300),aliases,status:explicitStatus,evidence:q.slice(0,180),confidence:safe.confidence==="high"?"high":"medium",milestones,constraints,decisions,nextStep,updatedAt:now.toISOString()})};
}
function createExplicitProjectMemoryRecord(question,now=new Date()) {
 const q=String(question||"").trim();
 if(q.length<8||SENSITIVE.test(q))return null;
 const normalized=normalizeInteractionText(q);
 if(/(?:אולי|אולי כדאי|מתלבט|מתלבטת|לא בטוח|לא בטוחה|רק חושב|רק חושבת|אולי בעתיד|לא החלטתי)/.test(normalized))return null;
 if(/(?:לא עובד|לא עובדת|לא בונה|לא מפתח|לא מפתחת|לא מקים|לא מקימה|לא יוצר|לא יוצרת)/.test(normalized))return null;
 const active=/^(?:אני )?(?:עובד|עובדת|בונה|מפתח|מפתחת|מקים|מקימה|יוצר|יוצרת|משדרג|משדרגת|התחלתי לעבוד)/.test(normalized)
  ||/(?:יש לי פרויקט חדש|הפרויקט החדש שלי|התחלתי פרויקט חדש)/.test(normalized);
 const action="(?:עובד|עובדת|בונה|מפתח|מפתחת|מקים|מקימה|יוצר|יוצרת|משדרג|משדרגת|התחלתי לעבוד)";
 const anchor=new RegExp("(?:"+action+") (?:עכשיו )?(?:כאנ )?(?:על )?(?:פרויקט|מערכת|בוט|אפליקציה|אתר|פיתוח)|יש לי פרויקט חדש|הפרויקט החדש שלי|התחלתי פרויקט חדש").test(normalized);
 if(!active||!anchor)return null;
 const tailMatch=q.match(/(?:עובד|עובדת|בונה|מפתח|מפתחת|מקים|מקימה|יוצר|יוצרת|משדרג|משדרגת)\s+כאן\s+פרויקט חדש\s+של\s+(.+)$/i)
  ||q.match(/(?:עובד|עובדת|בונה|מפתח|מפתחת|מקים|מקימה|יוצר|יוצרת|משדרג|משדרגת|התחלתי לעבוד)\s+(?:עכשיו\s+)?על\s+(.+)$/i)
  ||q.match(/(?:אני\s+)?(?:בונה|מפתח|מפתחת|מקים|מקימה|יוצר|יוצרת|משדרג|משדרגת)\s+(?:את\s+)?(.+)$/i)
  ||q.match(/(?:יש לי|התחלתי)\s+(?:פרויקט חדש|פרויקט)\s*(?:של\s*)?(.+)$/i)
  ||q.match(/הפרויקט החדש שלי\s*(?:הוא|זה)?\s*(.+)$/i);
 let name=String(tailMatch?.[1]||"פרויקט חדש").trim()
  .replace(/^פרויקט חדש של\s*/i,"").replace(/^פרויקט חדש\s*/i,"")
  .replace(/^של\s*/i,"").replace(/[.!?,;:]+$/g,"").trim().slice(0,100);
 if(name.length<3)name="פרויקט חדש";
 const summary="המשתמש ציין שהוא עובד על "+name;
 const record=createProjectMemoryRecord(q,summary,{name,summary,status:"active",confidence:"medium"},now);
 return record?{...record,name,summary}:null;
}


function createProjectUpdateMemoryRecord(question,projectFacts=[],now=new Date()) {
 const q=String(question||"").trim();
 const kind=classifyProjectUpdateKind(q);
 if(!kind||SENSITIVE.test(q))return null;
 const facts=(Array.isArray(projectFacts)?projectFacts:[]).filter(f=>f?.category==="projects");
 const parsed=facts.map(parseProjectFact).filter(Boolean);
 const resolution=resolveProjectReference(q,facts);
 let project=resolution.status==="matched"?resolution.project:null;
 if(resolution.status==="ambiguous")return null;
 if(!project) {
  const active=parsed.filter(p=>p.status==="active");
  if(active.length===1)project=active[0];
  else if(active.length>1) {
   const ranked=active.map(p=>({...p,activityAt:Date.parse(p.updatedAt||"")})).sort((a,b)=>b.activityAt-a.activityAt);
   const latest=ranked[0],second=ranked[1];
   const latestAge=now.getTime()-latest.activityAt;
   const separation=latest.activityAt-second.activityAt;
   // A just-mentioned project can be inferred from a very recent, clearly newer update.
   // Otherwise multiple active projects remain ambiguous and are never guessed.
   if(Number.isFinite(latest.activityAt)&&latestAge>=0&&latestAge<=2*60*60*1000&&
      (!Number.isFinite(second.activityAt)||separation>=30*60*1000))project=latest;
   else return null;
  } else if(active.length===0&&parsed.length===1&&parsed[0].status!=="completed")project=parsed[0];
  else return null;
 }
 const prefixes={
  constraint:/^(?:(?:אז|וגם|בנוסף|רק)\s+)?(?:(?:זה )?חשוב לי(?: ש)?|חשוב לנו(?: ש)?|הדרישה שלי(?: היא)?|הדרישות שלנו(?: הן)?|תנאי חשוב(?: הוא)?|העיקר שיהיה|אני רוצה ש(?:זה|המערכת|הפרויקט|הפתרון)? ?(?:יהיה|תהיה|יהיו)?|לא רוצה ש(?:זה|המערכת|הפרויקט)? ?(?:יהיה|תהיה|יהיו)?|עדיף שיהיה|חייב(?:ת)? להיות|צריך(?:ה)? להיות|זול וטוב|זולה ואיכותית|עלות נמוכה|בלי הוצאות מיותרות|בתקציב נמוך)\s*/i,
  decision:/^(?:החלטנו(?: ש)?|החלטתי(?: ש)?|סיכמנו(?: ש)?|בחרנו(?: ש)?|הבחירה היא|נלך על|הוחלט ש)\s*/i,
  milestone:/^(?:אבן דרך(?: היא)?|סיימנו(?: את)?|השלמנו(?: את)?|הגענו לשלב|עברנו לשלב|בוצע בהצלחה|הושלם|הוספנו|הטמענו|עלה לאוויר|עבר לפרודקשנ)\s*/i,
  nextStep:/^(?:הצעד הבא(?: הוא)?|השלב הבא(?: הוא)?|המשימה הבאה(?: היא)?|צריך עכשיו|נשאר לנו|מכאן צריך)\s*/i
 };
 let detail=q.replace(prefixes[kind],"").replace(/[.!?,;:]+$/g,"").trim();
 if(detail.length<3)detail=q.slice(0,140);
 detail=detail.slice(0,140);
 const updated={...project};
 if(kind==="constraint"||kind==="decision"||kind==="milestone") {
  const field=kind==="constraint"?"constraints":kind==="decision"?"decisions":"milestones";
  const current=Array.isArray(updated[field])?updated[field]:[];
  const key=normalizeMemoryText(detail);
  const merged=current.filter(x=>normalizeMemoryText(x)!==key);
  merged.push(detail);
  updated[field]=merged.slice(-10);
 } else {
  updated.nextStep=detail.slice(0,160);
 }
 updated.version=3;
 updated.evidence=q.slice(0,180);
 updated.updatedAt=now.toISOString();
 return {factKey:project.factKey,content:JSON.stringify(updated),kind,detail,projectName:project.name};
}

function inferExplicitProjectStatus(question,allowContextual=false) {
 const q=normalizeInteractionText(question);
 const hasProjectAnchor=/(?:פרויקט|מערכת|בוט|אפליקציה|אתר|פיתוח)/.test(q);
 if(/(?:לא סיימתי|לא השלמתי|לא הקפאתי|לא השהיתי|לא עצרתי|לא הפסקתי|כמעט|עדיין לא|נשאר|עוד צריך|צריך לבדוק|רק לבדוק|רק נשאר)/.test(q))return "unknown";
 if((allowContextual||hasProjectAnchor)&&/(?:סיימתי אותו|סיימתי את זה|סיימתי את הפרויקט|סיימתי את פרויקט|השלמתי אותו|השלמתי את זה|השלמתי את הפרויקט|השלמתי את פרויקט|הפרויקט הושלמ|המערכת מוכנה|הפיתוח הסתיים)/.test(q))return "completed";
 if((allowContextual||hasProjectAnchor)&&/(?:הקפאתי את הפרויקט|השהיתי את הפרויקט|עצרתי את הפרויקט|הפסקתי לעבוד על הפרויקט|לא ממשיכ כרגע)/.test(q))return "paused";
 if((allowContextual||hasProjectAnchor)&&/(?:חזרתי לעבוד על|חזרתי לפרויקט|ממשיכ לעבוד על|אני עובד על הפרויקט)/.test(q))return "active";
 return null;
}

// Merge a new project summary into an existing record without erasing confirmed state.
function mergeProjectMemoryRecord(question,summary,structured=null,existingFacts=[],now=new Date()) {
 if(isProjectRecallQuestion(question))return null;
 const projectFacts=(Array.isArray(existingFacts)?existingFacts:[]).filter(f=>f?.category==="projects");
 const fresh=createProjectMemoryRecord(question,summary,structured,now);
 const inferredStatus=inferExplicitProjectStatus(question,Boolean(structured&&typeof structured==="object"));
 const exact=fresh?projectFacts.find(f=>f.fact_key===fresh.factKey):null;
 const resolution=exact?{status:"matched",project:parseProjectFact(exact)}:resolveProjectReference(question,projectFacts);
 if(resolution.status==="ambiguous"&&!exact)return null;
 const existing=exact?parseProjectFact(exact):resolution.status==="matched"?resolution.project:null;
 if(!fresh&&!existing)return null;
 if(!existing) {
  if(!fresh)return null;
  if(inferredStatus) {
   try {
    const value=JSON.parse(fresh.content);
    value.status=inferredStatus;
    if(inferredStatus==="completed")value.nextStep=null;
    return {factKey:fresh.factKey,content:JSON.stringify(value)};
   } catch(_) { return null; }
  }
  return fresh;
 }
 if(!fresh&&!structured&& !inferredStatus)return null;
 let incoming={};
 if(fresh) {
  try{incoming=JSON.parse(fresh.content);}catch(_){return null;}
 } else if(structured&&typeof structured==="object") {
  const safe=structured;
  incoming={
   name:String(safe.name||existing.name),
   summary:String(safe.summary||summary||existing.summary||"").slice(0,300),
   status:["active","paused","completed","unknown"].includes(safe.status)?safe.status:"unknown",
   nextStep:String(safe.next_step||"").trim().slice(0,160)||null,
   aliases:Array.isArray(safe.aliases)?safe.aliases.slice(0,8).map(x=>String(x).slice(0,50)):[],
   milestones:Array.isArray(safe.milestones)?safe.milestones.slice(-10).map(x=>String(x).slice(0,120)):[],
   constraints:Array.isArray(safe.constraints)?safe.constraints.slice(-10).map(x=>String(x).slice(0,140)):[],
   decisions:Array.isArray(safe.decisions)?safe.decisions.slice(-10).map(x=>String(x).slice(0,140)):[],
   confidence:safe.confidence==="high"?"high":"medium"
  };
 } else {
  incoming={name:existing.name,summary:String(summary||existing.summary||"").slice(0,300),status:"unknown",nextStep:null,aliases:[],milestones:[],constraints:[],decisions:[],confidence:existing.confidence||"medium"};
 }
 const status=inferredStatus==="unknown"?(existing.status||"unknown"):inferredStatus||(incoming.status==="unknown"?(existing.status||"unknown"):incoming.status);
 const nextStep=status==="completed"?null:(incoming.nextStep||existing.nextStep||null);
 const aliases=[...new Set([...(existing.aliases||[]),...(incoming.aliases||[])])].slice(0,16);
 const milestones=[...new Set([...(existing.milestones||[]),...(incoming.milestones||[])])].slice(-10);
 const constraints=[...new Set([...(existing.constraints||[]),...(incoming.constraints||[])])].slice(-10);
 const decisions=[...new Set([...(existing.decisions||[]),...(incoming.decisions||[])])].slice(-10);
 const merged={
  ...existing,...incoming,name:existing.name||incoming.name,
  summary:incoming.summary||existing.summary||"",
  status,nextStep,aliases,milestones,constraints,decisions,
  confidence:incoming.confidence==="high"?"high":existing.confidence||"medium",
  evidence:String(question||"").trim().slice(0,180),
  updatedAt:now.toISOString()
 };
 return {factKey:existing.factKey||(fresh&&fresh.factKey),content:JSON.stringify(merged)};
}

function parseInitiativeMarker(content) {
 if(content&&typeof content==="object"&&!Array.isArray(content)) {
  return content.promptedAt&&Number.isFinite(Date.parse(content.promptedAt))?{...content}:null;
 }
 const raw=String(content||"").trim();
 if(!raw)return null;
 try {
  const value=JSON.parse(raw);
  if(value&&typeof value==="object"&&value.promptedAt)return value;
 } catch(_) {}
 const oldDate=Date.parse(raw);
 return Number.isFinite(oldDate)?{promptedAt:new Date(oldDate).toISOString(),outcome:"pending"}:null;
}
function classifyInitiativeFeedback(input) {
 const text=normalizeInteractionText(input).replace(/[.,!?;:״׳"\u05F3\u05F4]/g,"").trim();
 if(text.split(/\s+/).filter(Boolean).length>6)return null;
 if(/^(?:כנ|כנ נמשיכ|כנ בוא נמשיכ|כנ נתקדמ|כנ בוא נתקדמ|יאללה|יאללה נמשיכ|יאללה נתקדמ|בוא נמשיכ|בוא נתקדמ|נמשיכ|תמשיכ|אפשר)$/.test(text))return "accepted";
 if(/^(?:לא|לא כרגע|לא עכשיו|עזוב|עזוב כרגע|לא רוצה|לא נמשיכ|נדחה את זה)$/.test(text))return "declined";
 return null;
}
function buildInitiativeMarker(previous, outcome, now=Date.now()) {
 const prior=parseInitiativeMarker(previous)||{};
 const days=outcome==="declined"?30:7;
 return {
  ...prior,
  outcome,
  respondedAt:new Date(now).toISOString(),
  nextEligibleAt:new Date(now+days*DAY).toISOString()
 };
}
function selectProactiveProject(projectFacts=[],memoryFacts=[],now=Date.now()) {
 const markers=new Map((Array.isArray(memoryFacts)?memoryFacts:[])
  .filter(f=>f?.category==="initiative")
  .map(f=>[f.fact_key,parseInitiativeMarker(f.content)]));
 return (Array.isArray(projectFacts)?projectFacts:[])
  .map(parseProjectFact)
  .filter(p=>p&&p.status==="active"&&String(p.nextStep||"").trim()&&p.updatedAt&&p.confidence!=="low")
  .map(p=>{
   const age=now-Date.parse(p.updatedAt);
   const marker=markers.get("project_"+p.factKey);
   const nextEligible=Date.parse(marker?.nextEligibleAt||"");
   const promptedAt=Date.parse(marker?.promptedAt||"");
   const cooldown=marker?.outcome==="declined"?30*DAY:7*DAY;
   const cooling=Number.isFinite(nextEligible)?now<nextEligible:(Number.isFinite(promptedAt)&&now-promptedAt<cooldown);
   const ageDays=age/DAY;
   const score=ageDays/21+(p.confidence==="high"?.35:0)+Math.min((p.milestones||[]).length,5)*.03;
   return {...p,age,cooling,score};
  })
  .filter(p=>Number.isFinite(p.age)&&p.age>=3*DAY&&p.age<=21*DAY&&!p.cooling)
  .sort((a,b)=>b.score-a.score||b.age-a.age)[0]||null;
}

function detectRecurringIssue(rows=[],now=Date.now()) {
 const generic=new Set(["תקלה","בעיה","באג","שגיאה","נכשל","עובד","תיקון","לא","משהו","זה","הזה","הזאת","שוב","כרגע"]);
 const candidates=(Array.isArray(rows)?rows:[]).map(row=>{
  const question=String(row?.question||"").trim();
  const created=Date.parse(row?.created_at||"");
  if(!question||SENSITIVE.test(question)||!/(?:תקלה|בעיה|באג|שגיאה|לא עובד|נכשל|לא מצליח|לא מצליחה|נתקע|נופל)/i.test(question))return null;
  if(!Number.isFinite(created)||now-created<0||now-created>21*DAY)return null;
  // Use one normalized stem per word; the general tokenizer's multiple prefixes
  // would otherwise count the same Hebrew word several times.
  const tokens=[...new Set(normalizeMemoryText(question).split(" ").map(x=>x.length>3&&/^[והבכלמ]/.test(x)?x.slice(1):x)
   .filter(x=>x.length>=3&&!STOP.has(x)&&!generic.has(x)))];
  return tokens.length?{row,question,created,tokens}:null;
 }).filter(Boolean);
 if(candidates.length<3)return null;
 const clusters=[];
 for(const seed of candidates){
  const cluster=candidates.filter(item=>{
   const overlap=seed.tokens.filter(token=>item.tokens.includes(token)).length;
   return overlap>=1&&overlap/Math.min(seed.tokens.length,item.tokens.length)>=0.5;
  });
  const days=new Set(cluster.map(item=>new Date(item.created).toISOString().slice(0,10)));
  if(cluster.length<3||days.size<2)continue;
  const frequency=new Map();
  for(const item of cluster)for(const token of item.tokens)frequency.set(token,(frequency.get(token)||0)+1);
  const topic=[...frequency.entries()].filter(([,count])=>count>=2).sort((a,b)=>b[1]-a[1]).slice(0,2).map(([token])=>token);
  if(!topic.length)continue;
  const key=topic.slice().sort().join("_").slice(0,60);
  clusters.push({count:cluster.length,topic:topic.join(" "),key,lastSeen:Math.max(...cluster.map(item=>item.created))});
 }
 return clusters.sort((a,b)=>b.count-a.count||b.lastSeen-a.lastSeen)[0]||null;
}

function cosineSimilarity(a,b) {
 if(!Array.isArray(a)||!Array.isArray(b)||a.length!==b.length||!a.length)return 0;
 let dot=0,aa=0,bb=0;
 for(let i=0;i<a.length;i++){const x=Number(a[i]),y=Number(b[i]);if(!Number.isFinite(x)||!Number.isFinite(y))return 0;dot+=x*y;aa+=x*x;bb+=y*y;}
 return aa&&bb?dot/(Math.sqrt(aa)*Math.sqrt(bb)):0;
}
function rankSemanticMemories(rows,queryEmbedding,limit=4,threshold=0.58) {
 if(!Array.isArray(rows)||!Array.isArray(queryEmbedding))return [];
 return rows.map(row=>{
  try {
   const data=JSON.parse(String(row.content||""));
   const score=cosineSimilarity(queryEmbedding,data.embedding);
   if(score<threshold||!data.summary)return null;
   return {score,row:{question:String(data.question||data.summary).slice(0,240),answer:String(data.summary).slice(0,300),created_at:data.createdAt||row.updated_at||null,semanticScore:score}};
  }catch(_){return null;}
 }).filter(Boolean).sort((a,b)=>b.score-a.score).slice(0,Math.min(Math.max(Number(limit)||4,1),8)).map(x=>x.row);
}
function buildMemoryContextBrief({projectResolution,facts=[],relatedRows=[],maxChars=1800}={}) {
 const parts=[];
 if(projectResolution?.status==="matched"&&projectResolution.project){
  const p=projectResolution.project;
  parts.push("פרויקט שזוהה: "+p.name+". מצב שמור: "+(p.status||"לא ידוע")+". עדכון אחרון: "+(p.summary||"אין סיכום")+".");
  if(p.constraints?.length)parts.push("דרישות ואילוצים שאושרו: "+p.constraints.slice(-5).join("; ")+".");
  if(p.decisions?.length)parts.push("החלטות שהתקבלו: "+p.decisions.slice(-5).join("; ")+".");
  if(p.milestones?.length)parts.push("אבני דרך שהושלמו/דווחו: "+p.milestones.slice(-5).join("; ")+".");
  if(p.nextStep)parts.push("הצעד הבא שאושר: "+p.nextStep+".");
 }
 else if(projectResolution?.status==="ambiguous")parts.push("יש כמה פרויקטים אפשריים ואין לבחור ביניהם בניחוש: "+projectResolution.candidates.map(p=>p.name).join("; ")+".");
 const durable=(Array.isArray(facts)?facts:[]).filter(f=>["profile","preferences","projects","learning","goals"].includes(f.category)).filter(f=>!(f.category==="projects"&&projectResolution?.status==="matched"&&parseProjectFact(f)?.factKey===projectResolution.project?.factKey)).slice(0,5).map(f=>{
  if(f.category==="projects"){
   const p=parseProjectFact(f); if(!p)return "";
   return ["פרויקט נוסף: "+p.name+" (מצב: "+(p.status||"לא ידוע")+") — "+(p.summary||""),
    p.constraints?.length?"דרישות: "+p.constraints.slice(-3).join("; "):"",
    p.decisions?.length?"החלטות: "+p.decisions.slice(-3).join("; "):"",
    p.milestones?.length?"אבני דרך: "+p.milestones.slice(-3).join("; "):"",
    p.nextStep?"הצעד הבא: "+p.nextStep:""].filter(Boolean).join(". ");
  }
  return f.category+"/"+f.fact_key+": "+String(f.content||"").slice(0,180);
 }).filter(Boolean);
 parts.push(...durable,...(Array.isArray(relatedRows)?relatedRows:[]).slice(0,2).map(r=>"שיחה קודמת: "+String(r.question||"").slice(0,140)+" | תשובה: "+String(r.answer||"").slice(0,180)));
 return parts.join("\n").slice(0,maxChars);
}

module.exports = {
  normalizeInteractionText, classifyConversationTopic, shouldMentionPreviousTopic,
  shouldGenerateConversationTopicSummary, shouldUseSemanticRecall,
  detectExplicitPreferences, greetingFor, normalizeMemoryText, tokenize, expandSemanticTokens,
  rankConversationMemories, cosineSimilarity, rankSemanticMemories, isVagueProjectReference,
  parseProjectFact, resolveProjectReference, createProjectMemoryRecord, createExplicitProjectMemoryRecord, createProjectUpdateMemoryRecord, hasProjectUpdateSignal, mergeProjectMemoryRecord, isProjectRecallQuestion,
  inferExplicitProjectStatus, parseInitiativeMarker, classifyInitiativeFeedback, buildInitiativeMarker, selectProactiveProject, detectRecurringIssue, buildMemoryContextBrief
};
