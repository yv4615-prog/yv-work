"use strict";

const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const FormData = require("form-data");
const crypto = require("crypto");

function createAudioService({ axios, ffmpeg, workDir, sanitizeYemotText, safeErrorMeta }) {
  const WORK_DIR = workDir;
  // Short repeated answers/greetings reuse the already-uploaded Yemot file:
  // no Google TTS, ffmpeg, or upload on a hit. Bounded + TTL so stale audio
  // (deleted on Yemot) is regenerated. Key is a hash; text is never stored.
  const TTS_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
  const TTS_CACHE_MAX = 100;
  const TTS_CACHE_MAX_CHARS = 300;
  const ttsCache = new Map();
  const ttsInFlight = new Map();
  function ttsCacheKey(text, targetFolder, lang) {
    return crypto.createHash("sha256").update(`${lang}\n${targetFolder}\n${text}`).digest("hex");
  }
  function ttsCacheGet(key) {
    const hit = ttsCache.get(key);
    if (!hit) return null;
    if (Date.now() - hit.at > TTS_CACHE_TTL_MS) { ttsCache.delete(key); return null; }
    ttsCache.delete(key); ttsCache.set(key, hit); // LRU touch
    return hit;
  }
  function ttsCacheSet(key, value) {
    ttsCache.delete(key);
    ttsCache.set(key, { ...value, at: Date.now() });
    while (ttsCache.size > TTS_CACHE_MAX) ttsCache.delete(ttsCache.keys().next().value);
  }
  function sendYemotReadResponse(res, text, paramName = "path") {
    const clean = sanitizeYemotText(text, 500);
    // Yemot will not record again into a parameter already present in the
    // request, so each round in the same call needs a fresh parameter name
    // (path, path_2, path_3, ...). A fixed name made follow-up recordings
    // in the same call come back empty.
    const safeParam = /^path(_\d+)?$/.test(String(paramName || "")) ? String(paramName) : "path";
    res.set("Content-Type", "text/plain; charset=utf-8");
    console.log("🟣 [Yemot Read] מבקש הקלטה דינמית מהמתקשר (" + clean.length + " תווי הנחיה)");
    // Never send an empty t- prompt: Yemot skips the recording step for
    // "read=t-=path_N" and resends the old recording, looping in silence.
    // With no spoken prompt, play the short beep file in extension 1
    // (pbeep.wav) instead of speaking a cue every round.
    const prompt = clean ? "t-" + clean : "f-/1/pbeep";
    return res.send("read=" + prompt + "=" + safeParam + ",,record,/Transcription,,no");
  }

  function sendYemotTtsResponse(res, text, returnFolder = "1") {
    // Never return an empty spoken answer: silence reads as a broken bot.
    const clean = sanitizeYemotText(text) || "לא שמעתי טוב אפשר לחזור על זה";
    res.set("Content-Type", "text/plain; charset=utf-8");
    console.log(`🟡 [Response TTS] תשובת TTS נשלחת (תיקייה /${returnFolder}, ${clean.length} תווים)`);
    return res.send(`id_list_message=t-${clean}&go_to_folder=/${returnFolder}`);
  }
  
  // Yemot cross-folder playback reference: l-/<folder>.f-<basename>
  // The .wav extension is resolved by Yemot and must not be included.
  function buildPlaybackReference(folderNumber, fileName) {
    const safeFolder = String(folderNumber || "1").replace(/^\/+|\/+$/g, "");
    const playbackName = String(fileName || "").replace(/^\/+/, "");
    if (!safeFolder || !playbackName || /[\/\\]/.test(playbackName)) {
      throw new Error("Invalid Yemot playback folder or filename");
    }
    const format = String(process.env.YEMOT_PLAYBACK_FORMAT || "A").toUpperCase();
    if (format === "B") return `f-ivr/${safeFolder}/${playbackName}`;
    if (format === "C") return `f-/ivr/${safeFolder}/${playbackName}`;
    return `l-/${safeFolder}.f-${playbackName}`;
  }

  // Keypad read: speak the prompt, then collect a single digit.
  // Shape proven on the songs extension:
  // read=t-<text>=<var>,,1,1,<timeout>,No,no,no,,<allowed digits dot-joined>,,Ok,<none value>
  // The variable name must be fresh on every read in a call, or Yemot
  // treats the read as already answered and resends the old digit.
  function sendYemotKeypadResponse(res, text, varName, allowedDigits = ["1", "0"], timeoutSeconds = 15, noneValue = "end") {
    const clean = sanitizeYemotText(text, 500) || "הקש אחד להמשך";
    const safeVar = /^[A-Za-z][A-Za-z0-9_]*$/.test(String(varName || "")) ? String(varName) : "key1";
    const allowed = (Array.isArray(allowedDigits) ? allowedDigits : ["1", "0"])
      .map((d) => String(d).trim())
      .filter((d) => /^[0-9*#]$/.test(d))
      .join(".") || "1.0";
    const timeout = Math.max(3, Math.min(120, Number.parseInt(timeoutSeconds, 10) || 15));
    const none = /^[A-Za-z0-9_#*]+$/.test(String(noneValue || "")) ? String(noneValue) : "end";
    res.set("Content-Type", "text/plain; charset=utf-8");
    console.log(`🟣 [Yemot Keypad] מבקש מקש (${clean.length} תווי הנחיה)`);
    return res.send(
      "read=t-" + clean + "=" +
      [safeVar, "", "1", "1", String(timeout), "No", "no", "no", "", allowed, "", "Ok", none].join(",")
    );
  }

  // Speak a final message and end the call politely.
  function sendYemotHangupResponse(res, text) {
    const clean = sanitizeYemotText(text) || "תודה ולהתראות";
    res.set("Content-Type", "text/plain; charset=utf-8");
    console.log(`🟡 [Response Hangup] הודעת סיום (${clean.length} תווים)`);
    return res.send(`id_list_message=t-${clean}&go_to_folder=hangup`);
  }

  // Transfer the caller to another extension with no announcement.
  // Used by the trial gate (allowed -> menu) and the root menu digit
  // routing. (Cash only since 2026-12-27: no payment transfer.)
  function sendYemotGoToFolder(res, folder) {
    const safe = /^\/[0-9]+(\/[0-9]+)?$/.test(String(folder || "")) ? String(folder) : "/";
    res.set("Content-Type", "text/plain; charset=utf-8");
    console.log(`➡️ [Yemot GoTo] מעבר לשלוחה ${safe}`);
    return res.send(`go_to_folder=${safe}`);
  }

  function sendYemotFileResponse(res, folderNumber = "1", fileName = "000", returnFolder = "1") {
    res.set("Content-Type", "text/plain; charset=utf-8");
    const command = `id_list_message=${buildPlaybackReference(folderNumber, fileName)}&go_to_folder=/${returnFolder}`;
    console.log(`🟢 [Response File] פקודת השמעה: ${command}`);
    return res.send(command);
  }

  function convertToYemotWav(inputPath, outputPath) {
    const start = Date.now();
    return new Promise((resolve, reject) => {
      console.log("🎚️ [FFmpeg] מתחיל המרה");
      ffmpeg(inputPath)
        .noVideo()
        .audioCodec("pcm_s16le")
        .audioChannels(1)
        .audioFrequency(8000)
        .format("wav")
        .on("end", () => {
          console.log(`✅ [FFmpeg] ההמרה הסתיימה תוך ${Date.now() - start}ms`);
          resolve();
        })
        .on("error", (err) => {
          console.error(`❌ [FFmpeg Error] כשל בהמרה (${Date.now() - start}ms):`, safeErrorMeta(err));
          reject(err);
        })
        .save(outputPath);
    });
  }
  
  const TTS_CHUNK_CHARS = 180;
  // An empty/near-empty TTS file must never be played: it sounds like a
  // broken bot. 8kHz mono WAV is 16KB/sec, so a real short answer is
  // several KB; anything under these floors is treated as empty and the
  // text is sent to TTS again (up to two retries) before falling back to
  // Yemot's own t- voice.
  const MIN_TTS_MP3_BYTES = 512;
  const MIN_TTS_WAV_BYTES = 2000;
  const isUsableTtsSize = (bytes, min = MIN_TTS_WAV_BYTES) =>
    Number.isFinite(bytes) && bytes >= min;
  // Google TTS can return a near-silent file instead of an error when it
  // rate-limits the server IP: a 0.29s silent WAV (4,686 bytes) passed the
  // size floor and the caller heard only a beep. A usable answer must be
  // long enough for its text and actually contain speech-level samples.
  function isUsableTtsWav(buffer, textLength = 0) {
    if (!Buffer.isBuffer(buffer) || buffer.length < MIN_TTS_WAV_BYTES) return false;
    const durationSec = buffer.length / 16000; // 8kHz mono 16-bit
    const minDurationSec = Math.max(0.6, Math.min(10, Number(textLength || 0) * 0.02));
    if (durationSec < minDurationSec) return false;
    let maxAbs = 0;
    for (let i = 44; i + 1 < buffer.length; i += 2) {
      const sample = Math.abs(buffer.readInt16LE(i));
      if (sample > maxAbs) maxAbs = sample;
      if (maxAbs >= 500) return true;
    }
    return maxAbs >= 500;
  }

  // Google TTS מקבל טקסט קצר בלבד לכל בקשה, לכן מחלקים לפי מילים
  function chunkTextForTts(text, maxChars = TTS_CHUNK_CHARS) {
    const words = String(text || "").split(/\s+/).filter(Boolean);
    const chunks = [];
    let current = "";
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (candidate.length > maxChars && current) {
        chunks.push(current);
        current = word;
      } else {
        current = candidate;
      }
    }
    if (current) chunks.push(current);
    return chunks;
  }
  
  // איחוד קבצי WAV שנוצרו באותו פורמט לקובץ אחד
  function concatWavFiles(files, outputPath) {
    if (files.length === 1) {
      fs.copyFileSync(files[0], outputPath);
      return Promise.resolve();
    }
    const listPath = `${outputPath}.txt`;
    fs.writeFileSync(listPath, files.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join("\n"));
    const cleanupList = () => {
      try {
        if (fs.existsSync(listPath)) fs.unlinkSync(listPath);
      } catch (_) {}
    };
    return new Promise((resolve, reject) => {
      ffmpeg()
        .input(listPath)
        .inputOptions(["-f", "concat", "-safe", "0"])
        .outputOptions(["-c", "copy"])
        .format("wav")
        .on("end", () => {
          cleanupList();
          resolve();
        })
        .on("error", (err) => {
          cleanupList();
          reject(err);
        })
        .save(outputPath);
    });
  }
  
  // Google Cloud Text-to-Speech (paid, API key) — first layer.
  // Key comes from env GOOGLE_TTS_API_KEY only, never from code.
  // Voice from GOOGLE_TTS_VOICE, default he-IL-Wavenet-A (free tier).
  // Any failure falls back to the free Translate endpoint below, per chunk.
  async function synthesizeCloudTtsChunk(text, lang = "he") {
    const apiKey = String(process.env.GOOGLE_TTS_API_KEY || "").trim();
    if (!apiKey) throw new Error("GOOGLE_TTS_API_KEY not set");
    if (String(process.env.GOOGLE_TTS_ENABLED || "true").toLowerCase() === "false") {
      throw new Error("Cloud TTS disabled by GOOGLE_TTS_ENABLED=false");
    }
    const voiceName = String(process.env.GOOGLE_TTS_VOICE || "he-IL-Wavenet-A").trim();
    const languageCode = lang === "he" ? "he-IL" : `${lang}-${lang.toUpperCase()}`;
    const response = await axios.post(
      `https://texttospeech.googleapis.com/v1/text:synthesize?key=${encodeURIComponent(apiKey)}`,
      {
        input: { text },
        voice: { languageCode, name: voiceName },
        audioConfig: { audioEncoding: "MP3" }
      },
      { timeout: 8000 }
    );
    const audioContent = response.data?.audioContent;
    if (!audioContent) throw new Error("Cloud TTS returned no audioContent");
    const buf = Buffer.from(audioContent, "base64");
    if (!isUsableTtsSize(buf.byteLength, MIN_TTS_MP3_BYTES)) {
      throw new Error(`Cloud TTS returned an empty audio file (${buf.byteLength} bytes)`);
    }
    return buf;
  }

  async function generateAndUploadGoogleTtsUncached(text, token, fileBaseName, targetFolder = "1", lang = "he", trace = null) {
    const stepStart = Date.now();
    const uniqueId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const convertedFilePath = path.join(WORK_DIR, `temp_converted_${fileBaseName}_${uniqueId}.wav`);
    const tempFiles = [convertedFilePath];
    const remoteFileName = `${fileBaseName}.wav`;
  
    const safeText = String(text || "").trim();
    console.log(`🎙️ [Google-TTS] בקשת שמע (${safeText.length} תווים, תיקייה ${targetFolder})`);
  
    try {
      if (!safeText) {
        throw new Error("Empty text passed to Google TTS");
      }
  
      const cloudEnabled = !!String(process.env.GOOGLE_TTS_API_KEY || "").trim()
        && String(process.env.GOOGLE_TTS_ENABLED || "true").toLowerCase() !== "false";
      const chunks = chunkTextForTts(safeText, cloudEnabled ? 900 : TTS_CHUNK_CHARS);
      console.log(`🧩 [Google-TTS] מחולק ל-${chunks.length} מקטעים${cloudEnabled ? " (Cloud TTS)" : " (Translate)"}`);
      const partWavFiles = chunks.map((_, i) => {
        const rawPath = path.join(WORK_DIR, `temp_raw_${fileBaseName}_${uniqueId}_${i}.mp3`);
        const partPath = path.join(WORK_DIR, `temp_part_${fileBaseName}_${uniqueId}_${i}.wav`);
        tempFiles.push(rawPath, partPath);
        return { rawPath, partPath };
      });

      // Google TTS and WAV conversion are independent per chunk. Two workers shorten
      // long answers without flooding the TTS endpoint or spawning unbounded ffmpeg jobs.
      const workerCount = Math.min(2, chunks.length);
      let googleFetchMs = 0;
      let wavConvertMs = 0;
      const chunkProcessingStartedAt = Date.now();
      const workers = Array.from({ length: workerCount }, (_, workerIndex) => (async () => {
        for (let i = workerIndex; i < chunks.length; i += workerCount) {
          const { rawPath, partPath } = partWavFiles[i];
          const fetchStartedAt = Date.now();
          let audioData = null;
          if (cloudEnabled) {
            try {
              audioData = await synthesizeCloudTtsChunk(chunks[i], lang);
              console.log(`☁️ [Cloud-TTS] מקטע ${i} סונתז ב-Cloud TTS (${audioData.byteLength} bytes)`);
            } catch (cloudErr) {
              console.warn(`⚠️ [Cloud-TTS] מקטע ${i} נכשל, נופל ל-Translate:`, safeErrorMeta(cloudErr));
            }
          }
          if (!audioData) {
            const googleTtsUrl = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(chunks[i])}&tl=${lang}&client=tw-ob`;
            const response = await axios.get(googleTtsUrl, {
              responseType: "arraybuffer",
              headers: { "User-Agent": "Mozilla/5.0" },
              timeout: 15000
            });
            googleFetchMs += Date.now() - fetchStartedAt;
            if (!isUsableTtsSize(response.data?.byteLength, MIN_TTS_MP3_BYTES)) {
              throw new Error(`Google TTS returned an empty audio file for chunk ${i} (${response.data?.byteLength || 0} bytes)`);
            }
            audioData = Buffer.from(response.data);
          } else {
            googleFetchMs += Date.now() - fetchStartedAt;
          }
          fs.writeFileSync(rawPath, audioData);
          const convertStartedAt = Date.now();
          await convertToYemotWav(rawPath, partPath);
          wavConvertMs += Date.now() - convertStartedAt;
        }
      })());
      const workerResults = await Promise.allSettled(workers);
      const failedWorker = workerResults.find((result) => result.status === "rejected");
      if (failedWorker) throw failedWorker.reason;
      const chunkWallMs = Date.now() - chunkProcessingStartedAt;
      trace?.record("google_tts_and_ffmpeg", chunkWallMs, "ok", {
        google_fetch_sum_ms: googleFetchMs, ffmpeg_sum_ms: wavConvertMs,
        chunks: chunks.length, workers: workerCount
      });
      console.log(`⏱️ [TTS Timing] יצירה והמרה: wall=${chunkWallMs}ms | Google=${googleFetchMs}ms | FFmpeg=${wavConvertMs}ms | chunks=${chunks.length}`);
  
      console.log(`🎙️ [Google-TTS] שלב 2/3: איחוד ${partWavFiles.length} מקטעים...`);
      const concatStartedAt = Date.now();
      await concatWavFiles(partWavFiles.map(({ partPath }) => partPath), convertedFilePath);
      trace?.record("wav_concat", Date.now() - concatStartedAt, "ok", { chunks: partWavFiles.length });
  
      const stat = fs.statSync(convertedFilePath);
      if (trace?.meta) trace.meta.wav_bytes = stat.size;
      console.log(`📄 [WAV Check] קובץ השמע מוכן | גודל: ${stat.size} bytes`);
      if (!isUsableTtsWav(fs.readFileSync(convertedFilePath), safeText.length)) {
        throw new Error(`Converted WAV is empty, silent, or too short for its text (${stat.size} bytes, ${safeText.length} chars)`);
      }
  
      console.log("🎙️ [Google-TTS] שלב 3/3: מעלה את הקובץ לימות המשיח...");
      const form = new FormData();
      form.append("file", fs.createReadStream(convertedFilePath), {
        filename: remoteFileName,
        contentType: "audio/wav"
      });
  
      const uploadPath = `ivr2:/${targetFolder}/${remoteFileName}`;
      const uploadUrl = `https://www.call2all.co.il/ym/api/UploadFile?${new URLSearchParams({
        token: String(token),
        path: uploadPath
      }).toString()}`;
  
      const uploadStartedAt = Date.now();
      const uploadRes = await axios.post(uploadUrl, form, {
        headers: form.getHeaders(),
        timeout: 30000,
        maxBodyLength: Infinity,
        maxContentLength: Infinity
      });
      trace?.record("yemot_upload", Date.now() - uploadStartedAt, "ok", {
        wav_bytes: stat.size, response_size: Number(uploadRes.data?.size) || null,
        message_code: uploadRes.data?.messageCode == null ? null : String(uploadRes.data.messageCode)
      });
      console.log(`⏱️ [TTS Timing] העלאה לימות: ${Date.now() - uploadStartedAt}ms`);
      console.log(`📬 [Yemot Upload] התקבלה תגובה | messageCode=${uploadRes.data?.messageCode ?? "n/a"} | size=${uploadRes.data?.size ?? "n/a"}`);
  
      if (uploadRes.data?.messageCode && String(uploadRes.data.messageCode) !== "0") {
        throw new Error(`Yemot upload error ${uploadRes.data.messageCode}: ${uploadRes.data.message || "unknown error"}`);
      }
  
      if (!uploadRes.data || (!uploadRes.data.path && !uploadRes.data.size)) {
        throw new Error("Yemot did not confirm the uploaded file");
      }
      const uploadedSize = Number(uploadRes.data.size) || 0;
      if (uploadedSize && !isUsableTtsSize(uploadedSize)) {
        throw new Error(`Yemot stored an empty TTS file (${uploadedSize} bytes)`);
      }
  
      console.log(`✅ [Google-TTS Done] הועלה בהצלחה (${Date.now() - stepStart}ms סה"כ)`);
      return { fileBaseName, folder: targetFolder, cached: false };
    } catch (err) {
      trace?.record("tts_failure", Date.now() - stepStart, "error", {
        http_status: err?.response?.status || null, code: err?.code || null, name: err?.name || "Error"
      });
      console.error(`❌ [Google-TTS Fail] נכשל אחרי ${Date.now() - stepStart}ms:`, safeErrorMeta(err));
      return false;
    } finally {
      for (const filePath of tempFiles) {
        try {
          if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
        } catch (cleanupError) {
          console.warn("⚠️ [Cleanup Temp] כשל במחיקת קובץ זמני:", cleanupError.message);
        }
      }
    }
  }

  async function generateWithRetries(safeText, token, fileBaseName, targetFolder, lang, trace) {
    // Empty/small TTS file (or any TTS failure): send the text again, up
    // to two retries. Only after all attempts fail does the caller fall
    // back to Yemot's t- voice, so an empty file is never played.
    for (let attempt = 1; attempt <= 3; attempt++) {
      const result = await generateAndUploadGoogleTtsUncached(safeText, token, fileBaseName, targetFolder, lang, trace);
      if (result) return result;
      if (attempt < 3) console.warn(`⚠️ [Google-TTS Retry] ניסיון ${attempt} החזיר קובץ ריק/נכשל; שולח את הטקסט שוב`);
    }
    return false;
  }

  async function generateAndUploadGoogleTts(text, token, fileBaseName, targetFolder = "1", lang = "he", trace = null) {
    // Sanitize before cache lookup so stale identity text can neither hit
    // an old cached file nor be synthesized again.
    const safeText = sanitizeYemotText(text);
    if (!safeText || safeText.length > TTS_CACHE_MAX_CHARS) {
      return generateWithRetries(safeText, token, fileBaseName, targetFolder, lang, trace);
    }
    const key = ttsCacheKey(safeText, targetFolder, lang);
    const hit = ttsCacheGet(key);
    if (hit) {
      trace?.record("tts_cache", 0, "hit", { text_chars: safeText.length });
      console.log("⚡ [TTS Cache] תשובה חוזרת מהמטמון, בלי יצירה והעלאה");
      return { fileBaseName: hit.fileBaseName, folder: hit.folder, cached: true };
    }
    if (ttsInFlight.has(key)) return ttsInFlight.get(key);
    const pending = generateWithRetries(safeText, token, fileBaseName, targetFolder, lang, trace)
      .then((result) => {
        if (result) ttsCacheSet(key, result);
        return result;
      })
      .finally(() => ttsInFlight.delete(key));
    ttsInFlight.set(key, pending);
    return pending;
  }

  return {
    sendYemotReadResponse,
    sendYemotTtsResponse,
    sendYemotKeypadResponse,
    sendYemotHangupResponse,
    sendYemotGoToFolder,
    sendYemotFileResponse,
    buildPlaybackReference,
    convertToYemotWav,
    chunkTextForTts,
    concatWavFiles,
    isUsableTtsSize,
    isUsableTtsWav,
    synthesizeCloudTtsChunk,
    generateAndUploadGoogleTts
  };
}


module.exports = { createAudioService };
