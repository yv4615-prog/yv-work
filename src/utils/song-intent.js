"use strict";

function normalizeSongText(value) {
  return String(value || "")
    .replace(/[\u0591-\u05C7]/g, "")
    .replace(/[,.?!:;'"״׳`_\-*~#–—&?=<>/()\\[\\]{}]/g, " ")
    .replace(/ם/g, "מ")
    .replace(/ן/g, "נ")
    .replace(/ץ/g, "צ")
    .replace(/ף/g, "פ")
    .replace(/ך/g, "כ")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

const QUESTION_WORDS = new Set(["מה", "איך", "מי", "למה", "איפה", "מתי", "כמה", "האם"].map(normalizeSongText));
const SONG_VERBS = [
  "תשמיע", "תשמיעי", "תשמיעו", "השמע", "השמיע", "השמיעי", "השמיעו",
  "תנגן", "תנגני", "נגן", "נגני", "תשים", "תשימי", "שים", "שימי",
  "תפעיל", "תפעילי", "תפעילו", "הפעל", "הפעילי", "הפעילו",
  "תוריד", "תורידי", "תורידו", "הורד", "הורידי", "הורידו", "להוריד"
];
const NORMALIZED_SONG_VERBS = SONG_VERBS.map(normalizeSongText);
const SONG_VERB_RE = new RegExp(
  "(?:^| )(" + NORMALIZED_SONG_VERBS.sort((a, b) => b.length - a.length).join("|") + ")(?: |$)(.*)$"
);

const RECOMMENDATION_PHRASES = [
  "תמליץ לי על שיר", "תציע לי שיר",
  "תבחר לי שיר", "תבחר שיר", "תן לי שיר", "תני לי שיר",
  "תשמיע לי משהו", "תשמיע משהו", "תנגן לי משהו",
  "תפתיע אותי עם שיר", "תפתיע אותי", "בא לי שיר",
  "משהו טוב לשמוע", "משהו לשמוע", "שיר אקראי",
  "שים לי שיר", "תשים לי שיר", "תפעיל לי שיר", "תשמיע לי שיר", "תנגן לי שיר",
  "שים לי מוזיקה", "תפעיל מוזיקה"
].map(normalizeSongText);

function cleanSongName(value) {
  return String(value || "")
    .replace(/^((לי|לנו|את|אה|השיר|שיר|הבא|הבאה) )+/, "")
    .replace(/( (בבקשה|תודה|עכשיו|רגע))+$/, "")
    .trim()
    .replace(/^של /, "")
    .trim()
    .replace(/^(?:שיר|השיר|הבא|הבאה)$/, "");
}

function detectSongIntent(value) {
  const norm = normalizeSongText(value);
  if (!norm) return null;
  if (QUESTION_WORDS.has(norm.split(" ")[0])) return null;

  if (RECOMMENDATION_PHRASES.some((phrase) => norm.includes(phrase))) {
    return { name: null, recommendation: true };
  }

  let name = null;
  const verb = norm.match(SONG_VERB_RE) || norm.match(/(?:^| )(?:אפשר|אתה יכול|את יכולה|תוכל|תוכלי) (להשמיע|לנגנ|לשמוע)(?: |$)(.*)$/);
  if (verb) {
    const verbWord = verb[1];
    const rest = verb[2].trim();
    const firstWord = rest.split(" ")[0] || "";
    if (QUESTION_WORDS.has(firstWord)) return null;
    if ((verbWord === normalizeSongText("שים") || verbWord === normalizeSongText("תשים")) && firstWord === "לב") return null;

    const strongPlaybackVerbs = new Set(["תשמיע", "תשמיעי", "תשמיעו", "תנגנ", "תנגני", "נגנ", "נגני", "תפעיל", "תפעילי", "תפעילו", "הפעל", "הפעילי", "הפעילו", "תוריד", "תורידי", "תורידו", "הורד", "הורידי", "הורידו", "להוריד", "להשמיע", "לנגנ", "לשמוע"]);
    const hasSongMarker = /^(לי|לנו|את|שיר|משהו)( |$)/.test(rest) || strongPlaybackVerbs.has(verbWord);
    if (!hasSongMarker) return null;
    name = rest;
  } else {
    const want = norm.match(/(?:^| )(?:אני )?רוצה לשמוע(?: |$)(.*)$/) || norm.match(/(?:^| )בא לי לשמוע(?: |$)(.*)$/);
    if (!want) return null;
    name = want[1].trim();
  }

  name = cleanSongName(name);
  return { name, recommendation: false };
}

// Independent authorization gate for model-produced PLAY_SONG directives.
// It requires a clear playback command in the caller's own transcription.
function isExplicitSongRequest(value) {
  const norm = normalizeSongText(value);
  if (!norm) return false;
  if (detectSongIntent(norm)) return true;

  const hasSongObject = /(?:^| )(?:שיר|שירים|מוזיקה|משהו)(?: |$)/.test(norm);
  const hasPlaybackVerb = NORMALIZED_SONG_VERBS.some((verb) => norm.split(" ").includes(verb)) ||
    /(?:^| )(?:השמע|השמיעי|לשמוע)(?: |$)/.test(norm);
  const hasListenIntent = /(?:^| )(?:אני )?רוצה לשמוע(?: |$)/.test(norm) || /(?:^| )בא לי לשמוע(?: |$)/.test(norm);
  return hasSongObject && hasPlaybackVerb || hasListenIntent && hasSongObject;
}

function parseSongRequest(value) {
  const match = String(value || "").match(/(?:^|\n)\s*PLAY_SONG\s*[:_\-]?\s*([^\r\n]*)/i);
  if (!match) return null;
  return match[1]
    .replace(/["'׳״*\`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
}

module.exports = {
  normalizeSongText,
  detectSongIntent,
  isExplicitSongRequest,
  parseSongRequest
};
