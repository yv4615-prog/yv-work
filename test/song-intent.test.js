"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  normalizeSongText,
  detectSongIntent,
  isExplicitSongRequest,
  parseSongRequest
} = require("../src/utils/song-intent");

test("normalizes Hebrew final letters consistently with server transcription", () => {
  assert.equal(normalizeSongText("תנגן"), "תנגנ");
  assert.equal(normalizeSongText("נגן"), "נגנ");
  assert.equal(normalizeSongText("תשים"), "תשימ");
});

test("detects the exact Deepgram request before and after final-letter normalization", () => {
  const expected = { name: "זושה", recommendation: false };
  assert.deepEqual(detectSongIntent("תנגן לי שיר של זושה"), expected);

  // The server normalizes final Hebrew letters before calling the detector.
  assert.deepEqual(detectSongIntent("תנגנ לי שיר של זושה"), expected);
  assert.equal(isExplicitSongRequest("תנגנ לי שיר של זושה"), true);
});

test("detects common playback verbs", () => {
  assert.equal(detectSongIntent("תשמיע לי את חנן בן ארי").name, "חננ בנ ארי");
  assert.equal(detectSongIntent("השמיע לי שיר של זושה").name, "זושה");
  assert.equal(detectSongIntent("השמיעו לי שיר של זושה").name, "זושה");
  assert.equal(detectSongIntent("נגן שיר").name, "");
  assert.equal(detectSongIntent("תנגן לי שיר").name, "");
  assert.equal(detectSongIntent("תשימי לי שיר").name, "");
  assert.equal(detectSongIntent("אפשר לנגן לי שיר של זושה").name, "זושה");
  assert.equal(detectSongIntent("אתה יכול להשמיע לי זושא").name, "זושא");
  assert.equal(detectSongIntent("בא לי לשמוע שיר של זושה").name, "זושה");
});

test("recognizes download-style song requests", () => {
  assert.deepEqual(detectSongIntent("אני רוצה שתוריד לי את השיר של ישי ריבו"), {
    name: "ישי ריבו", recommendation: false
  });
  assert.deepEqual(detectSongIntent("תוריד לי שיר של זושה"), {
    name: "זושה", recommendation: false
  });
  assert.deepEqual(detectSongIntent("תורידי לי את השיר"), {
    name: null, recommendation: true
  });
  assert.equal(isExplicitSongRequest("תוריד לי את השיר של זושה"), true);
});

test("does not mistake questions and idioms for playback", () => {
  assert.equal(detectSongIntent("תנגן מה זה"), null);
  assert.equal(detectSongIntent("שים לב"), null);
  assert.equal(detectSongIntent("מה זה לנגן"), null);
  assert.equal(detectSongIntent("מה זה לנגן שיר"), null);
  assert.equal(detectSongIntent("איך אפשר לנגן שיר"), null);
  assert.equal(detectSongIntent("האם זה שיר טוב"), null);
  assert.equal(detectSongIntent("תשימי לב לשיר"), null);
});

test("recognizes additional spoken playback requests without changing song handling", () => {
  assert.deepEqual(detectSongIntent("תפעיל לי את השיר של ישי ריבו"), {
    name: "ישי ריבו",
    recommendation: false
  });
  assert.deepEqual(detectSongIntent("תשמיע לי שיר"), {
    name: null,
    recommendation: true
  });
  assert.deepEqual(detectSongIntent("שים לי מוזיקה"), {
    name: null,
    recommendation: true
  });
  assert.equal(detectSongIntent("תפעיל מצב טיסה"), null);
  assert.equal(detectSongIntent("תשים לב"), null);
});

test("recognizes explicit recommendations separately from named songs", () => {
  assert.deepEqual(detectSongIntent("תבחר לי שיר"), {
    name: null,
    recommendation: true
  });
  assert.equal(detectSongIntent("תשמיע לי משהו").recommendation, true);
});

test("model marker is authorized only by an explicit playback request", () => {
  assert.equal(isExplicitSongRequest("תנגן לי שיר של זושה"), true);
  assert.equal(isExplicitSongRequest("אני רוצה לשמוע שיר"), true);
  assert.equal(isExplicitSongRequest("ספר לי על השיר של זושה"), false);
  assert.equal(isExplicitSongRequest("מי זה זושה"), false);
  assert.equal(isExplicitSongRequest("מה זה לנגן שיר"), false);
});

test("parses a single-line PLAY_SONG directive safely", () => {
  assert.equal(parseSongRequest("PLAY_SONG: זושה"), "זושה");
  assert.equal(parseSongRequest("הנה הבקשה\nPLAY_SONG - Zusha"), "Zusha");
  assert.equal(parseSongRequest("תנגן לי זושה"), null);
  assert.equal(parseSongRequest("PLAY_SONG:"), "");
});
