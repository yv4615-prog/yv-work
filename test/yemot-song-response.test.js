"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createAudioService } = require("../src/services/media");
const { sanitizeYemotText } = require("../src/utils/yemot-text");

function createAudio() {
  return createAudioService({
    axios: {}, ffmpeg: () => {}, workDir: "/tmp",
    sanitizeYemotText, safeErrorMeta: () => "error"
  });
}

test("uploaded song uses the upstream Yemot intro-file-return sequence", () => {
  const audio = createAudio();
  let command = "";
  const response = {
    set(name, value) { assert.equal(name, "Content-Type"); assert.equal(value, "text/plain; charset=utf-8"); },
    send(value) { command = value; return value; }
  };
  audio.sendYemotSongResponse(response, "8", "000.wav", "1", "שיר בדיקה");
  assert.equal(command, "id_list_message=t-הנה השיר שיר בדיקה.l-/8.f-000.wav.g-/1");
});

test("uploaded song sanitizes title and supports a WAV basename", () => {
  const audio = createAudio();
  let command = "";
  const response = { set() {}, send(value) { command = value; return value; } };
  audio.sendYemotSongResponse(response, "8", "001.wav", "2", "שיר, בדיקה!");
  assert.equal(command, "id_list_message=t-הנה השיר שיר בדיקה.l-/8.f-001.wav.g-/2");
});

test("playback reference supports the same A/B/C formats as the reference project", () => {
  const audio = createAudio();
  const previous = process.env.YEMOT_PLAYBACK_FORMAT;
  try {
    delete process.env.YEMOT_PLAYBACK_FORMAT;
    assert.equal(audio.buildPlaybackReference("1", "song.wav"), "l-/1.f-song.wav");
    process.env.YEMOT_PLAYBACK_FORMAT = "B";
    assert.equal(audio.buildPlaybackReference("1", "song.wav"), "f-ivr/1/song.wav");
    process.env.YEMOT_PLAYBACK_FORMAT = "C";
    assert.equal(audio.buildPlaybackReference("1", "song.wav"), "f-/ivr/1/song.wav");
  } finally {
    if (previous === undefined) delete process.env.YEMOT_PLAYBACK_FORMAT;
    else process.env.YEMOT_PLAYBACK_FORMAT = previous;
  }
});
