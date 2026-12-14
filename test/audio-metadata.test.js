"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { inspectAudioBuffer } = require("../src/utils/audio-metadata");

function makeWav({ sampleRate = 8000, channels = 1, bits = 16, seconds = 1 } = {}) {
  const bytesPerSample = bits / 8;
  const dataBytes = sampleRate * channels * bytesPerSample * seconds;
  const buffer = Buffer.alloc(44 + dataBytes);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(buffer.length - 8, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * channels * bytesPerSample, 28);
  buffer.writeUInt16LE(channels * bytesPerSample, 32);
  buffer.writeUInt16LE(bits, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(dataBytes, 40);
  return buffer;
}

test("inspects WAV codec, rate, channels, bit depth, and duration", () => {
  const metadata = inspectAudioBuffer(makeWav({ sampleRate: 8000, channels: 1, bits: 16, seconds: 2 }));
  assert.equal(metadata.container, "wav");
  assert.equal(metadata.codec, "pcm");
  assert.equal(metadata.sampleRateHz, 8000);
  assert.equal(metadata.channels, 1);
  assert.equal(metadata.bitsPerSample, 16);
  assert.equal(metadata.durationSeconds, 2);
});

test("detects common non-WAV audio containers", () => {
  assert.equal(inspectAudioBuffer(Buffer.from("fLaCxxxx")).contentType, "audio/flac");
  assert.equal(inspectAudioBuffer(Buffer.from("OggSxxxx")).contentType, "audio/ogg");
  assert.equal(inspectAudioBuffer(Buffer.from("ID3xxxx")).contentType, "audio/mpeg");
});

test("handles missing and unknown audio safely", () => {
  assert.equal(inspectAudioBuffer(null).container, "unknown");
  assert.equal(inspectAudioBuffer(Buffer.from("unknown audio")).container, "unknown");
});
