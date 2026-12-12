// Characters that can break a Yemot command line (separators, quoting, brackets)
// or that the TTS engine reads aloud as noise. They are replaced with a space.
const UNSAFE_YEMOT_CHARS = /[,.?!:;'"״׳`_\-*~#–—&?=<>/()\\[\]{}]/g;

function sanitizeYemotText(text, maxLength = 0) {
  const clean = String(text ?? "")
    .replace(/[\r\n]+/g, " ")
    .replace(UNSAFE_YEMOT_CHARS, " ")
    .replace(/\s+/g, " ")
    .trim();
  return Number.isInteger(maxLength) && maxLength > 0 ? clean.slice(0, maxLength).trim() : clean;
}

module.exports = { sanitizeYemotText };
