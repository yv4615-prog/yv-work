"use strict";

function inspectAudioBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) {
    return { container: "unknown", contentType: "audio/wav" };
  }

  const signature = buffer.toString("ascii", 0, 4);
  if (signature === "fLaC") return { container: "flac", contentType: "audio/flac" };
  if (signature === "OggS") return { container: "ogg", contentType: "audio/ogg" };
  if (buffer.toString("ascii", 0, 3) === "ID3" || (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0)) {
    return { container: "mp3", contentType: "audio/mpeg" };
  }
  if (signature === "\u001aE\u00df\u00a3") return { container: "webm", contentType: "audio/webm" };

  if (buffer.length < 12) return { container: "unknown", contentType: "audio/wav" };
  if (signature === "RIFF" && buffer.toString("ascii", 8, 12) === "WAVE") {
    let offset = 12;
    let format = null;
    let dataBytes = 0;
    while (offset + 8 <= buffer.length) {
      const chunkId = buffer.toString("ascii", offset, offset + 4);
      const chunkSize = buffer.readUInt32LE(offset + 4);
      const chunkStart = offset + 8;
      if (chunkId === "fmt " && chunkSize >= 16 && chunkStart + 16 <= buffer.length) {
        format = {
          codec: ({ 1: "pcm", 3: "ieee_float", 6: "alaw", 7: "mulaw" })[buffer.readUInt16LE(chunkStart)] || "wav_format_unknown",
          channels: buffer.readUInt16LE(chunkStart + 2),
          sampleRateHz: buffer.readUInt32LE(chunkStart + 4),
          byteRate: buffer.readUInt32LE(chunkStart + 8),
          bitsPerSample: buffer.readUInt16LE(chunkStart + 14)
        };
      } else if (chunkId === "data") {
        dataBytes = Math.min(chunkSize, Math.max(0, buffer.length - chunkStart));
      }
      offset = chunkStart + chunkSize + (chunkSize % 2);
    }
    const durationSeconds = format?.byteRate > 0 && dataBytes > 0 ? dataBytes / format.byteRate : null;
    return {
      container: "wav", contentType: "audio/wav", ...format,
      dataBytes: dataBytes || null,
      durationSeconds: Number.isFinite(durationSeconds) ? Number(durationSeconds.toFixed(3)) : null
    };
  }

  return { container: "unknown", contentType: "audio/wav" };
}

module.exports = { inspectAudioBuffer };
