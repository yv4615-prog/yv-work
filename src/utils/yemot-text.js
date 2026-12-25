// Characters that can break a Yemot command line (separators, quoting, brackets)
// or that the TTS engine reads aloud as noise. They are replaced with a space.
const UNSAFE_YEMOT_CHARS = /[,.?!:;'"״׳`_\-*~#–—&?=<>/()\\[\]{}]/g;

function sanitizeYemotText(text, maxLength = 0) {
  const clean = String(text ?? "")
    // Old creator identity must never be spoken again, even if an old
    // conversation chain or cached reply still contains it.
    .replace(/אבי\s+המזרחי|אב\s+המזרחי/g, "yv ai")
    // Developer email is read slowly, part by part, so it is understood.
    .replace(/y\.?v\.?4615@gmail\.com/gi, "y נקודה v נקודה ארבע שש אחת חמש שטרודל gmail נקודה com")
    .replace(/[\r\n]+/g, " ")
    .replace(UNSAFE_YEMOT_CHARS, " ")
    .replace(/\s+/g, " ")
    .trim();
  return Number.isInteger(maxLength) && maxLength > 0 ? clean.slice(0, maxLength).trim() : clean;
}

module.exports = { sanitizeYemotText };
