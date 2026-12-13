"use strict";

const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const FormData = require("form-data");

function createAudioService({ axios, ffmpeg, workDir, sanitizeYemotText, safeErrorMeta }) {
  const WORK_DIR = workDir;
  function sendYemotReadResponse(res, text) {
    const clean = sanitizeYemotText(text, 500);
    res.set("Content-Type", "text/plain; charset=utf-8");
    console.log("🟣 [Yemot Read] מבקש הקלטה דינמית מהמתקשר (" + clean.length + " תווי הנחיה)");
    // Empty prompt preserves the recording step without speaking "אני מקשיב".
    const prompt = clean ? "t-" + clean : "t-";
    return res.send("read=" + prompt + "=path,,record,/Transcription,,no");
  }
  
  function sendYemotTtsResponse(res, text, returnFolder = "1") {
    const clean = sanitizeYemotText(text);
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

  function sendYemotFileResponse(res, folderNumber = "1", fileName = "000", returnFolder = "1") {
    res.set("Content-Type", "text/plain; charset=utf-8");
    const command = `id_list_message=${buildPlaybackReference(folderNumber, fileName)}&go_to_folder=/${returnFolder}`;
    console.log(`🟢 [Response File] פקודת השמעה: ${command}`);
    return res.send(command);
  }

  // Same Yemot sequence as the reference project: spoken intro -> uploaded WAV -> return.
  function sendYemotSongResponse(res, folderNumber, fileName, returnFolder = "1", songTitle = "") {
    const cleanTitle = sanitizeYemotText(songTitle || "שבחרתי בשבילך") || "שבחרתי בשבילך";
    const safeReturnFolder = String(returnFolder || "1").split("/").filter(Boolean).join("/");
    if (!safeReturnFolder || safeReturnFolder.includes(String.fromCharCode(92))) {
      throw new Error("Invalid Yemot return folder");
    }
    const sequence = `t-הנה השיר ${cleanTitle}.${buildPlaybackReference(folderNumber, fileName)}.g-/${safeReturnFolder}`;
    const command = `id_list_message=${sequence}`;
    res.set("Content-Type", "text/plain; charset=utf-8");
    console.log(`🟢 [Song Response] רצף פתיח -> קובץ -> חזרה: ${command}`);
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
  
  async function generateAndUploadGoogleTts(text, token, fileBaseName, targetFolder = "1", lang = "he", trace = null) {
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
  
      const chunks = chunkTextForTts(safeText);
      console.log(`🧩 [Google-TTS] מחולק ל-${chunks.length} מקטעים`);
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
          const googleTtsUrl = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(chunks[i])}&tl=${lang}&client=tw-ob`;
          const fetchStartedAt = Date.now();
          const response = await axios.get(googleTtsUrl, {
            responseType: "arraybuffer",
            headers: { "User-Agent": "Mozilla/5.0" },
            timeout: 15000
          });
          googleFetchMs += Date.now() - fetchStartedAt;
          if (!response.data || response.data.byteLength === 0) {
            throw new Error(`Google TTS returned an empty audio file for chunk ${i}`);
          }
          fs.writeFileSync(rawPath, Buffer.from(response.data));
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
      if (!stat.size || stat.size < 44) {
        throw new Error(`Converted WAV is empty or invalid (${stat.size} bytes)`);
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
  
      console.log(`✅ [Google-TTS Done] הועלה בהצלחה (${Date.now() - stepStart}ms סה"כ)`);
      return true;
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

  return {
    sendYemotReadResponse,
    sendYemotTtsResponse,
    sendYemotFileResponse,
    sendYemotSongResponse,
    buildPlaybackReference,
    convertToYemotWav,
    chunkTextForTts,
    concatWavFiles,
    generateAndUploadGoogleTts
  };
}

function createYoutubeService({ axios, supabase, workDir, rootDir, convertToYemotWav, normalizeText, safeErrorMeta }) {
  const WORK_DIR = workDir;
  const ROOT_DIR = rootDir;
  // ---------- yt-dlp ----------
  // סדר עדיפויות לבינארי: YTDLP_PATH, אחר כך bin/yt-dlp (מותקן ומאומת בזמן הבנייה על ידי scripts/install-yt-dlp.sh),
  // ואחרון עותק בזמן ריצה בתיקיית הזמני. אם הבינארי חסר, הוא מותקן בזמן ריצה עם אימות SHA-256 מול SHA2-256SUMS של אותה גרסה.
  const YTDLP_RUNTIME_PATH = path.join(os.tmpdir(), "yt-dlp");
  const YTDLP_RELEASES_URL = "https://github.com/yt-dlp/yt-dlp/releases";
  const YTDLP_FORCE_UPDATE_MIN_MS = 60 * 60 * 1000;
  let ytDlpInstallPromise = null;
  let ytDlpLastForcedUpdate = 0;
  
  function resolveYtDlp() {
    if (process.env.YTDLP_PATH) return process.env.YTDLP_PATH;
    const local = path.join(ROOT_DIR, "bin", "yt-dlp");
    if (fs.existsSync(local)) return local;
    return YTDLP_RUNTIME_PATH;
  }
  
  // YTDLP_VERSION אופציונלי (למשל 2026.08.19). בלעדיו משתמשים בגרסה האחרונה
  function ytDlpDownloadBase() {
    const tag = String(process.env.YTDLP_VERSION || "").trim();
    if (!tag) return `${YTDLP_RELEASES_URL}/latest/download`;
    if (!/^\d{4}\.\d{2}\.\d{2}(\.\d+)?$/.test(tag)) throw new Error("Invalid YTDLP_VERSION");
    return `${YTDLP_RELEASES_URL}/download/${tag}`;
  }
  
  async function installYtDlp(target) {
    const base = ytDlpDownloadBase();
    const headers = { "User-Agent": "gemini-yemot-bot" };
  
    const sums = await axios.get(`${base}/SHA2-256SUMS`, {
      headers, responseType: "text", timeout: 20000, maxRedirects: 5, maxContentLength: 1024 * 1024
    });
    const line = String(sums.data || "").split(/\r?\n/).find((l) => /[\s*]yt-dlp_linux\s*$/.test(l));
    const expected = line ? line.trim().split(/\s+/)[0].toLowerCase() : "";
    if (!/^[a-f0-9]{64}$/.test(expected)) throw new Error("yt-dlp_linux checksum not found in SHA2-256SUMS");
  
    const res = await axios.get(`${base}/yt-dlp_linux`, {
      headers, responseType: "arraybuffer", timeout: 120000, maxRedirects: 5, maxContentLength: 80 * 1024 * 1024
    });
    const binary = Buffer.from(res.data);
    const actual = crypto.createHash("sha256").update(binary).digest("hex");
    if (actual !== expected) throw new Error("yt-dlp SHA-256 verification failed");
  
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const tmpPath = `${target}.new`;
    try {
      fs.writeFileSync(tmpPath, binary, { mode: 0o755 });
      fs.chmodSync(tmpPath, 0o755);
      fs.renameSync(tmpPath, target);
    } finally {
      try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
    }
    console.log(`⬇️ [yt-dlp] גרסה מאומתת הותקנה (sha256 ${actual.slice(0, 12)})`);
  }
  
  // מחזיר true רק אם הותקן בינארי חדש. force=true מעדכן גם כשהבינארי קיים (לכל היותר פעם בשעה)
  async function ensureYtDlp(force = false) {
    if (process.env.YTDLP_PATH) return false;
    const target = resolveYtDlp();
    if (!force && fs.existsSync(target)) return false;
    if (force) {
      if (process.env.YTDLP_VERSION) return false;
      if (Date.now() - ytDlpLastForcedUpdate < YTDLP_FORCE_UPDATE_MIN_MS) return false;
      ytDlpLastForcedUpdate = Date.now();
    }
    if (!ytDlpInstallPromise) {
      ytDlpInstallPromise = installYtDlp(target).finally(() => { ytDlpInstallPromise = null; });
    }
    await ytDlpInstallPromise;
    return true;
  }
  
  function runYtDlp(args, timeoutMs = 90000) {
    return new Promise((resolve, reject) => {
      const child = spawn(resolveYtDlp(), [...args, "--verbose"], { stdio: ["ignore", "pipe", "pipe"] });
      let stderr = "";
      child.stderr.on("data", (d) => {
        // Keep a bounded tail only; verbose output can be large.
        stderr = (stderr + d.toString()).slice(-24000);
      });
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error("yt-dlp timeout"));
      }, timeoutMs);
      child.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else {
          // Keep only extractor/runtime diagnostics. Never log cookie, auth, proxy,
          // request-header, URL-query, or other potentially sensitive debug lines.
          const diagnostics = stderr.split(/\\r?\\n/)
            .filter((line) => /(?:WARNING|ERROR): \\[(?:youtube|jsc|js|pot)\\]/i.test(line))
            .filter((line) => !/(?:cookie|authorization|proxy|header|token|https?:\\/\\/)/i.test(line))
            .map((line) => line.replace(/\\s+/g, " ").slice(0, 500))
            .slice(-8)
            .join(" | ");
          const tail = diagnostics || stderr.trim().split(/\\r?\\n/).slice(-2).join(" | ").slice(-500) || "no diagnostic output";
          reject(new Error(`yt-dlp exit ${code}: ${tail}`));
        }
      });
    });
  }
  
  // תקציר שגיאה לאבחון. התוכן מגיע מ-yt-dlp וממערכת הקבצים, ולא מנתוני המתקשר
  function ytDlpErrorSummary(err) {
    const message = String(err?.message || err || "unknown error")
      .replace(/\s+/g, " ")
      .replace(/yt-cookies-work-[^\s:]+/g, "[cookies-file]")
      .replace(/([?&](?:key|token|access_token|api_key)=)[^&\s]+/gi, "$1[redacted]")
      .slice(0, 420);
    const status = err?.response?.status ? `http=${err.response.status} ` : "";
    return `${status}code=${err?.code || "n/a"} ${message}`.trim();
  }
  
  // מטמון זמני ומוגבל לקובצי המקור. Render עשוי למחוק אותו בפריסה/אתחול — לכן הוא best-effort בלבד.
  const YTDLP_AUDIO_CACHE_DIR = path.join(os.tmpdir(), "yemot-ytdlp-audio-cache");
  const YTDLP_AUDIO_CACHE_TTL_MS = 2 * 60 * 60 * 1000;
  const YTDLP_AUDIO_CACHE_MAX_BYTES = 120 * 1024 * 1024;
  const ytDlpInFlight = new Map();
  
  function getVideoIdFromUrl(videoUrl) {
    return String(videoUrl || "").match(/(?:v=|youtu\.be\/|\/shorts\/)([0-9A-Za-z_-]{11})/)?.[1] || null;
  }
  
  function pruneYtDlpAudioCache() {
    try {
      fs.mkdirSync(YTDLP_AUDIO_CACHE_DIR, { recursive: true });
      const files = fs.readdirSync(YTDLP_AUDIO_CACHE_DIR)
        .map((name) => {
          const filePath = path.join(YTDLP_AUDIO_CACHE_DIR, name);
          try { const stat = fs.statSync(filePath); return { filePath, size: stat.size, mtime: stat.mtimeMs }; }
          catch (_) { return null; }
        })
        .filter(Boolean)
        .sort((a, b) => a.mtime - b.mtime);
      let total = files.reduce((sum, file) => sum + file.size, 0);
      const now = Date.now();
      for (const file of files) {
        if (now - file.mtime > YTDLP_AUDIO_CACHE_TTL_MS || total > YTDLP_AUDIO_CACHE_MAX_BYTES) {
          try { fs.unlinkSync(file.filePath); total -= file.size; } catch (_) {}
        }
      }
    } catch (err) {
      console.warn("⚠️ [yt-dlp cache] ניקוי המטמון נכשל:", safeErrorMeta(err));
    }
  }
  
  function findCachedAudio(videoId) {
    if (!videoId) return null;
    pruneYtDlpAudioCache();
    const key = crypto.createHash("sha256").update(videoId).digest("hex");
    try {
      const match = fs.readdirSync(YTDLP_AUDIO_CACHE_DIR).find((name) => name.startsWith(key + "."));
      if (!match) return null;
      const cachedPath = path.join(YTDLP_AUDIO_CACHE_DIR, match);
      if (Date.now() - fs.statSync(cachedPath).mtimeMs > YTDLP_AUDIO_CACHE_TTL_MS) return null;
      return cachedPath;
    } catch (_) { return null; }
  }
  
  async function copyCachedAudio(cachedPath, outBase) {
    const ext = path.extname(cachedPath) || ".audio";
    const outputPath = outBase + ext;
    await fs.promises.copyFile(cachedPath, outputPath);
    return outputPath;
  }
  
  // yt-dlp משתמש כברירת מחדל בלקוחות המתוחזקים שלו. ניסיון fallback יחיד בלבד מונע ארבעה תהליכים סדרתיים.
  // אם כל הניסיונות נכשלים (לרוב yt-dlp ישן מדי), מתבצע עדכון מאומת אחד, לכל היותר פעם בשעה, ובסיבוב נוסף.
  async function downloadAudioWithYtDlp(videoUrl, outBase, suppliedVideoId = null, maxDurationMs = 90000) {
    const startedAt = Date.now();
    const deadline = startedAt + Math.max(1000, Number(maxDurationMs) || 90000);
    const videoId = suppliedVideoId || getVideoIdFromUrl(videoUrl);
    const cacheKey = videoId ? crypto.createHash("sha256").update(videoId).digest("hex") : null;
    const cachedPath = findCachedAudio(videoId);
    if (cachedPath) {
      const copied = await copyCachedAudio(cachedPath, outBase);
      console.log("⚡ [yt-dlp] מטמון אודיו: שימוש חוזר בקובץ שכבר הורד");
      return copied;
    }
  
    if (cacheKey && ytDlpInFlight.has(cacheKey)) {
      const sharedCachePath = await ytDlpInFlight.get(cacheKey);
      if (sharedCachePath && fs.existsSync(sharedCachePath)) {
        const copied = await copyCachedAudio(sharedCachePath, outBase);
        console.log("⚡ [yt-dlp] בקשה מקבילה אוחדה — שימוש בקובץ שכבר הורד");
        return copied;
      }
    }
  
    // לא מניחים שהבינארי קיים: אם הוא חסר, מתקינים אותו כאן לפני ההורדה
    try {
      await ensureYtDlp();
    } catch (err) {
      console.error("❌ [yt-dlp] התקנה נכשלה:", safeErrorMeta(err));
    }
  
    const baseArgs = [
      "-f", "bestaudio/best",
      "--no-playlist",
      "--no-warnings",
      "--no-part",
      "--js-runtimes", "node",
      "--remote-components", "ejs:github",
      "-o", `${outBase}.%(ext)s`
    ];
    // קובץ Secret ב-Render לקריאה בלבד; לכל הורדה עותק זמני ייחודי כדי למנוע התנגשויות במקביל.
    let cookieWorkPath = null;
    if (process.env.YTDLP_COOKIES_FILE) {
      const source = process.env.YTDLP_COOKIES_FILE;
      if (fs.existsSync(source)) {
        cookieWorkPath = path.join(os.tmpdir(), `yt-cookies-work-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.txt`);
        fs.copyFileSync(source, cookieWorkPath);
        baseArgs.push("--cookies", cookieWorkPath);
      } else {
        console.warn("⚠️ [yt-dlp] קובץ העוגיות לא נמצא");
      }
    }
    if (process.env.YTDLP_PROXY) baseArgs.push("--proxy", process.env.YTDLP_PROXY);
  
    const dir = path.dirname(outBase);
    const prefix = path.basename(outBase) + ".";
    const attempts = [
      { label: "ברירת מחדל yt-dlp", args: [] },
      { label: "web_safari fallback", args: ["--extractor-args", "youtube:player_client=web_safari"] }
    ];
  
    let resolveFlight = () => {};
    const flightPromise = cacheKey ? new Promise((resolve) => { resolveFlight = resolve; }) : null;
    if (cacheKey) ytDlpInFlight.set(cacheKey, flightPromise);
  
    const runAttempts = async () => {
      let lastError = null;
      for (let i = 0; i < attempts.length; i++) {
        const attempt = attempts[i];
        try {
          console.log(`📥 [yt-dlp] ניסיון ${i + 1}/${attempts.length}: ${attempt.label}`);
          const remainingMs = deadline - Date.now();
          if (remainingMs <= 1000) throw new Error("yt-dlp total download timeout");
          await runYtDlp([...baseArgs, ...attempt.args, videoUrl], Math.min(90000, remainingMs));
          const found = fs.readdirSync(dir).find((name) => name.startsWith(prefix));
          if (!found) throw new Error("yt-dlp did not produce an audio file");
          return path.join(dir, found);
        } catch (err) {
          lastError = err;
          console.warn(`⚠️ [yt-dlp] ${attempt.label} נכשל: ${ytDlpErrorSummary(err)}`);
          if (err && err.code === "ENOENT") {
            // הבינארי נעלם או לא הותקן: מנסים להתקין ואז ממשיכים לניסיון הבא
            await ensureYtDlp().catch((installError) => console.error("❌ [yt-dlp] התקנה נכשלה:", safeErrorMeta(installError)));
          }
        }
      }
      throw lastError || new Error("yt-dlp failed");
    };
  
    try {
      let downloadedPath;
      try {
        downloadedPath = await runAttempts();
      } catch (firstError) {
        let updated = false;
        try {
          if (deadline - Date.now() > 120000) updated = await ensureYtDlp(true);
        } catch (updateError) {
          console.error("❌ [yt-dlp] עדכון נכשל:", safeErrorMeta(updateError));
        }
        if (!updated) throw firstError;
        console.log("🔁 [yt-dlp] הבינארי עודכן ואומת, מנסה שוב");
        downloadedPath = await runAttempts();
      }
  
      if (cacheKey) {
        try {
          fs.mkdirSync(YTDLP_AUDIO_CACHE_DIR, { recursive: true });
          const cachePath = path.join(YTDLP_AUDIO_CACHE_DIR, cacheKey + path.extname(downloadedPath));
          const sourceSize = fs.statSync(downloadedPath).size;
          if (sourceSize <= YTDLP_AUDIO_CACHE_MAX_BYTES) {
            await fs.promises.copyFile(downloadedPath, cachePath);
            pruneYtDlpAudioCache();
            resolveFlight(fs.existsSync(cachePath) ? cachePath : null);
          } else {
            console.log(`ℹ️ [yt-dlp cache] הקובץ גדול מדי למטמון (${sourceSize} bytes)`);
            resolveFlight(null);
          }
        } catch (cacheError) {
          console.warn("⚠️ [yt-dlp cache] שמירת קובץ במטמון נכשלה:", cacheError.message);
          resolveFlight(null);
        }
      }
      console.log(`✅ [yt-dlp] הורדה הסתיימה תוך ${Date.now() - startedAt}ms`);
      return downloadedPath;
    } catch (err) {
      resolveFlight(null);
      throw err;
    } finally {
      if (cookieWorkPath) {
        try { if (fs.existsSync(cookieWorkPath)) fs.unlinkSync(cookieWorkPath); } catch (_) {}
      }
      if (cacheKey && ytDlpInFlight.get(cacheKey) === flightPromise) ytDlpInFlight.delete(cacheKey);
    }
  }
  
  // מטמון קצר לתוצאות חיפוש: חוסך קריאות API חוזרות לאותו שם שיר.
  const youtubeSearchCache = new Map();
  const YOUTUBE_SEARCH_CACHE_TTL_MS = 15 * 60 * 1000;
  
  function runYtDlpCapture(args, timeoutMs = 20000) {
    return new Promise((resolve, reject) => {
      const binary = resolveYtDlp();
      const child = spawn(binary, args, { stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      let settled = false;
      child.stdout.on("data", (data) => { stdout += data.toString(); });
      child.stderr.on("data", (data) => { stderr += data.toString(); });
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        child.kill("SIGKILL");
        reject(new Error(`yt-dlp search timeout after ${timeoutMs}ms (binary=${binary}); stderr: ${stderr.trim().slice(-700) || "empty"}`));
      }, timeoutMs);
      child.on("error", (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error(`yt-dlp spawn failed (binary=${binary}): ${err.code || err.message}`));
      });
      child.on("close", (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (code === 0) resolve({ stdout: stdout.trim(), stderr: stderr.trim() });
        else reject(new Error(`yt-dlp search exit ${code} (binary=${binary}): ${stderr.trim().slice(-700) || "no stderr"}`));
      });
    });
  }
  
  // Creates a private, writable copy of the Netscape cookie jar for yt-dlp.
  // Validation reports metadata only; cookie names, values and domains are never logged.
  function createWritableCookieCopy(purpose = "search") {
    let tempDir = null;
    try {
      const sourcePath = process.env.YTDLP_COOKIES_FILE;
      if (!sourcePath) throw new Error("cookie_path_not_configured");
      const sourceStat = fs.statSync(sourcePath);
      if (!sourceStat.isFile() || sourceStat.size <= 0 || sourceStat.size > 10 * 1024 * 1024) {
        throw new Error("cookie_file_size_or_type_invalid");
      }

      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), `yt-cookies-${purpose}-`));
      const tempPath = path.join(tempDir, "cookies.txt");
      fs.copyFileSync(sourcePath, tempPath, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(tempPath, 0o600);
      fs.accessSync(tempPath, fs.constants.R_OK | fs.constants.W_OK);

      const contents = fs.readFileSync(tempPath, "utf8").replace(/^\uFEFF/, "");
      const records = contents.split(/\r?\n/).filter((line) => {
        if (!line || (line.startsWith("#") && !line.startsWith("#HttpOnly_"))) return false;
        const cookieLine = line.startsWith("#HttpOnly_") ? line.slice("#HttpOnly_".length) : line;
        const fields = cookieLine.split("\t");
        return fields.length >= 7 && Boolean(fields[0]) &&
          /^(TRUE|FALSE)$/i.test(fields[1]) && fields[2].startsWith("/") &&
          /^(TRUE|FALSE)$/i.test(fields[3]) && /^\d+$/.test(fields[4]) && Boolean(fields[5]);
      });
      if (!records.length) throw new Error("cookie_file_format_invalid");

      return {
        path: tempPath,
        bytes: sourceStat.size,
        cookieCount: records.length,
        cleanup() {
          try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch (_) {}
        }
      };
    } catch (err) {
      if (tempDir) {
        try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch (_) {}
      }
      const code = err?.code && /^[A-Z0-9_]+$/.test(err.code) ? err.code : "validation_failed";
      throw new Error(`YouTube cookie file unavailable or invalid (${code})`);
    }
  }

  async function searchYoutubeVideoIdsWithYtDlp(query) {
    try {
      await ensureYtDlp();
    } catch (err) {
      console.error("❌ [YouTube Fallback] התקנת yt-dlp נכשלה:", ytDlpErrorSummary(err));
      return [];
    }

    const binary = resolveYtDlp();
    try {
      const stat = fs.statSync(binary);
      if (!(stat.mode & 0o111) || stat.size < 1024 * 1024) {
        throw new Error("yt-dlp binary is not executable or is incomplete");
      }
      console.log("🔧 [YouTube Fallback] בינארי yt-dlp זמין");
    } catch (err) {
      console.error("❌ [YouTube Fallback] בינארי לא זמין:", ytDlpErrorSummary(err));
      return [];
    }

    const variants = [String(query || "").trim()];
    if (/^זוש[אה]$/i.test(variants[0])) variants.push("Zusha", "Zusha music");
    const candidates = [...new Set(variants.filter(Boolean))];
    let refreshed = false;

    for (const candidate of candidates) {
      const args = [
        "--no-warnings",
        "--ignore-errors",
        "--skip-download",
        "--flat-playlist",
        "--playlist-end", "5",
        "--js-runtimes", "node",
        "--remote-components", "ejs:github",
        "--print", "%(id)s"
      ];

      let cookieCopy = null;
      if (process.env.YTDLP_COOKIES_FILE) {
        try {
          cookieCopy = createWritableCookieCopy("search");
        } catch (cookieError) {
          console.warn("⚠️ [YouTube Fallback] בדיקת קובץ העוגיות נכשלה:", ytDlpErrorSummary(cookieError));
          return [];
        }
        args.push("--cookies", cookieCopy.path);
        console.log(`🍪 [YouTube Fallback] קובץ עוגיות תקין ונגיש | bytes=${cookieCopy.bytes} | cookies=${cookieCopy.cookieCount} | writable=yes`);
      } else {
        console.warn("⚠️ [YouTube Fallback] חיפוש ללא קובץ עוגיות");
      }
      if (process.env.YTDLP_PROXY) args.push("--proxy", process.env.YTDLP_PROXY);

      const runSearch = async () => {
        const result = await runYtDlpCapture([...args, "ytsearch5:" + candidate], 30000);
        return [...new Set(result.stdout.split(/\r?\n/)
          .map((id) => id.trim())
          .filter((id) => /^[0-9A-Za-z_-]{11}$/.test(id)))].slice(0, 5);
      };

      try {
        let videoIds = [];
        try {
          videoIds = await runSearch();
        } catch (firstError) {
          console.warn("⚠️ [YouTube Fallback] חיפוש yt-dlp נכשל; מנסה עדכון מאומת:", ytDlpErrorSummary(firstError));
        }

        if (!videoIds.length && !refreshed) {
          refreshed = true;
          try {
            const updated = await ensureYtDlp(true);
            if (updated) {
              console.log("🔁 [YouTube Fallback] yt-dlp עודכן ואומת; מנסה שוב");
              videoIds = await runSearch();
            }
          } catch (updateError) {
            console.warn("⚠️ [YouTube Fallback] עדכון yt-dlp נכשל:", ytDlpErrorSummary(updateError));
          }
        }

        if (videoIds.length) {
          console.log(`✅ [YouTube Fallback] נמצאו ${videoIds.length} סרטונים דרך yt-dlp עבור "${candidate}"`);
          return videoIds;
        }
        console.warn("⚠️ [YouTube Fallback] yt-dlp לא החזיר מזהים עבור \"" + candidate + "\"");
      } catch (err) {
        console.warn("⚠️ [YouTube Fallback] ניסיון עבור \"" + candidate + "\" נכשל:", ytDlpErrorSummary(err));
      } finally {
        cookieCopy?.cleanup();
      }
    }
    return [];
  }
  
  async function searchYoutubeVideoIds(query, resultLimit = 5) {
    const apiKey = process.env.YOUTUBE_API_KEY;
    const cacheKey = normalizeText(query);
    const cached = youtubeSearchCache.get(cacheKey);
    if (cached && Date.now() - cached.at < YOUTUBE_SEARCH_CACHE_TTL_MS) {
      const ids = Array.isArray(cached.videoIds) ? cached.videoIds : (cached.videoId ? [cached.videoId] : []);
      console.log(`⚡ [YouTube] תוצאות חיפוש מהמטמון: ${ids.length} סרטונים`);
      return ids.slice(0, resultLimit);
    }
    if (cached) youtubeSearchCache.delete(cacheKey);

    const startedAt = Date.now();
    const candidates = [String(query || "").trim()];
    if (/^זוש[אה]$/i.test(candidates[0])) candidates.push("Zusha", "Zusha music");
    const uniqueCandidates = [...new Set(candidates.filter(Boolean))];

    if (apiKey) {
      for (const candidate of uniqueCandidates) {
        try {
          const response = await axios.get("https://www.googleapis.com/youtube/v3/search", {
            params: { part: "snippet", type: "video", maxResults: resultLimit, q: candidate, key: apiKey },
            timeout: 8000
          });
          const videoIds = [...new Set((response.data?.items || [])
            .map((item) => item?.id?.videoId)
            .filter((id) => /^[0-9A-Za-z_-]{11}$/.test(String(id || ""))))].slice(0, resultLimit);
          if (!videoIds.length) {
            console.warn(`⚠️ [YouTube] Data API לא החזיר תוצאות עבור "${candidate}"`);
            continue;
          }
          youtubeSearchCache.set(cacheKey, { videoId: videoIds[0], videoIds, at: Date.now() });
          if (youtubeSearchCache.size > 200) youtubeSearchCache.delete(youtubeSearchCache.keys().next().value);
          console.log(`🔎 [YouTube] נמצאו ${videoIds.length} תוצאות עבור "${candidate}" (${Date.now() - startedAt}ms)`);
          return videoIds;
        } catch (err) {
          console.warn(`⚠️ [YouTube] Data API נכשל עבור "${candidate}":`, safeErrorMeta(err));
        }
      }
    } else {
      console.warn("⚠️ [YouTube] חסר YOUTUBE_API_KEY; עובר לחיפוש yt-dlp");
    }

    for (const candidate of uniqueCandidates) {
      const fallbackIds = await searchYoutubeVideoIdsWithYtDlp(candidate);
      if (fallbackIds.length) {
        youtubeSearchCache.set(cacheKey, { videoId: fallbackIds[0], videoIds: fallbackIds, at: Date.now() });
        if (youtubeSearchCache.size > 200) youtubeSearchCache.delete(youtubeSearchCache.keys().next().value);
        console.log(`🔎 [YouTube] נמצאו ${fallbackIds.length} סרטונים בחיפוש חלופי עבור "${candidate}" (${Date.now() - startedAt}ms)`);
        return fallbackIds;
      }
    }
    console.warn(`⚠️ [YouTube] לא נמצאו תוצאות באף מנוע חיפוש (${Date.now() - startedAt}ms)`);
    return [];
  }

  async function searchYoutubeVideoId(query, randomPick = false) {
    const ids = await searchYoutubeVideoIds(query, randomPick ? 15 : 5);
    if (!ids.length) return null;
    if (!randomPick) return ids[0];
    const available = ids.filter((id) => !recentRecommendedSongIds.includes(id));
    const pool = available.length ? available : ids;
    const selected = pool[Math.floor(Math.random() * pool.length)];
    recentRecommendedSongIds.push(selected);
    if (recentRecommendedSongIds.length > 12) recentRecommendedSongIds.shift();
    return selected;
  }

  const yemotSongFolderCache = new Map();
  const YEMOT_SONG_FOLDER_CACHE_TTL_MS = 30000;
  const songUploadInFlight = new Map();
  const favoriteCopyInFlight = new Map();
  const recentRecommendedSongIds = [];
  
  async function getYemotFolderFileNames(token, folder) {
    const cacheKey = String(folder);
    const cached = yemotSongFolderCache.get(cacheKey);
    if (cached && Date.now() - cached.at < YEMOT_SONG_FOLDER_CACHE_TTL_MS) return cached.names;
    const response = await axios.get("https://www.call2all.co.il/ym/api/GetIvrTree", {
      params: { token: String(token), path: `ivr2:/${folder}` },
      timeout: 8000
    });
    if (response.data?.responseStatus && response.data.responseStatus !== "OK") {
      throw new Error("GetIvrTree: " + response.data.responseStatus);
    }
    const items = Array.isArray(response.data?.items) ? response.data.items : [];
    const names = new Set(items.map((item) => String(item?.name || "").split("/").pop()).filter(Boolean));
    yemotSongFolderCache.set(cacheKey, { names, at: Date.now() });
    return names;
  }
  
  async function isYemotSongCached(token, folder, fileName) {
    try {
      return (await getYemotFolderFileNames(token, folder)).has(fileName);
    } catch (err) {
      console.warn("⚠️ [Yemot song cache] לא ניתן לבדוק את תיקיית השירים:", safeErrorMeta(err));
      return null;
    }
  }
  
  async function downloadAndUploadToYemot(targetInput, token, fileBaseName, targetFolder = process.env.TARGET_AUDIO_FOLDER || "1", quota = {}) {
    const stepStart = Date.now();
    targetFolder = String(targetFolder || process.env.TARGET_AUDIO_FOLDER || "1").replace(/^\/+|\/+$/g, "") || "1";
    const uniqueId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const tempBase = path.join(WORK_DIR, `temp_song_${fileBaseName}_${uniqueId}`);
    let tempWavPath = "";
    let remoteFileName = "";
    let sharedCacheKey = null;
    let resolveSongFlight = null;
    let songFlightPromise = null;
    let quotaReservation = null;
    let quotaCommitted = false;
    let yemotUploadConfirmed = false;
    let videoId = null;

    const releaseCandidate = async () => {
      if (quotaReservation && !quotaCommitted && !yemotUploadConfirmed && typeof quota.onUploadFailure === "function") {
        await Promise.resolve(quota.onUploadFailure(quotaReservation)).catch(() => {});
      }
      quotaReservation = null;
      if (resolveSongFlight) resolveSongFlight(false);
      if (sharedCacheKey && songUploadInFlight.get(sharedCacheKey) === songFlightPromise) songUploadInFlight.delete(sharedCacheKey);
      sharedCacheKey = null;
      resolveSongFlight = null;
      songFlightPromise = null;
    };

    try {
      const cachedSong = await supabase.getSongCache(targetInput, targetFolder);
      if (cachedSong && /^\d{3,}\.wav$/i.test(String(cachedSong.yemot_file_name || ""))) {
        const exists = await isYemotSongCached(token, targetFolder, cachedSong.yemot_file_name);
        if (exists === true) return cachedSong.yemot_file_name;
      }

      const isUrl = /^https?:\/\//i.test(String(targetInput || ""));
      const legacySong = !isUrl ? await supabase.getSongCache(targetInput, "1") : null;
      const knownVideoId = getVideoIdFromUrl(targetInput) || legacySong?.youtube_video_id || null;
      const videoIds = knownVideoId
        ? [knownVideoId]
        : (isUrl ? [] : await searchYoutubeVideoIds(targetInput));
      if (!videoIds.length) throw new Error(`לא נמצאו סרטונים מתאימים עבור: ${String(targetInput || "").slice(0, 120)}`);

      let downloadedPath = null;
      let selectedWavPath = null;
      const candidates = [...new Set(videoIds)].slice(0, 5);
      const candidateDeadline = Date.now() + 180000;

      for (let index = 0; index < candidates.length; index++) {
        const remainingBudgetMs = candidateDeadline - Date.now();
        if (remainingBudgetMs <= 1000) {
          console.warn(`⏱️ [Song Candidate] הסתיים תקציב ההורדה הכולל אחרי ${index} מועמדים`);
          break;
        }
        const candidateId = candidates[index];
        const byVideo = await supabase.getSongByVideoId(candidateId, targetFolder);
        if (byVideo && /^\d{3,}\.wav$/i.test(String(byVideo.yemot_file_name || ""))) {
          const exists = await isYemotSongCached(token, targetFolder, byVideo.yemot_file_name);
          if (exists === true) return byVideo.yemot_file_name;
        }

        sharedCacheKey = `${targetFolder}:${candidateId}`;
        if (songUploadInFlight.has(sharedCacheKey)) {
          await songUploadInFlight.get(sharedCacheKey);
          const afterFlight = await supabase.getSongByVideoId(candidateId, targetFolder);
          if (afterFlight && await isYemotSongCached(token, targetFolder, afterFlight.yemot_file_name) === true) return afterFlight.yemot_file_name;
        }

        songFlightPromise = new Promise((resolve) => { resolveSongFlight = resolve; });
        songUploadInFlight.set(sharedCacheKey, songFlightPromise);

        if (typeof quota.beforeUpload === "function") {
          quotaReservation = await quota.beforeUpload();
          if (!quotaReservation) {
            await releaseCandidate();
            return false;
          }
        }

        const attemptBase = `${tempBase}.${index + 1}`;
        const attemptWavPath = `${attemptBase}_out.wav`;
        try {
          console.log(`📥 [Song Candidate] ניסיון ${index + 1}/${candidates.length} | videoId=${candidateId}`);
          downloadedPath = await downloadAudioWithYtDlp(`https://www.youtube.com/watch?v=${candidateId}`, attemptBase, candidateId, remainingBudgetMs);
          await convertToYemotWav(downloadedPath, attemptWavPath);
          const wavSize = fs.statSync(attemptWavPath).size;
          if (wavSize < 44) throw new Error("Converted WAV is empty or invalid");
          videoId = candidateId;
          selectedWavPath = attemptWavPath;
          tempWavPath = attemptWavPath;
          console.log(`✅ [Song Candidate] מועמד ${index + 1} עבר הורדה והמרה | wav_bytes=${wavSize}`);
          break;
        } catch (candidateError) {
          console.warn(`⚠️ [Song Candidate] מועמד ${index + 1}/${candidates.length} נכשל | videoId=${candidateId} | ${ytDlpErrorSummary(candidateError)}`);
          await releaseCandidate();
          try {
            for (const name of fs.readdirSync(WORK_DIR)) {
              if (name.startsWith(path.basename(attemptBase) + ".")) fs.unlinkSync(path.join(WORK_DIR, name));
            }
            if (fs.existsSync(attemptWavPath)) fs.unlinkSync(attemptWavPath);
          } catch (_) {}
          downloadedPath = null;
          selectedWavPath = null;
          continue;
        }
      }

      if (!videoId || !selectedWavPath) throw new Error(`כל ${candidates.length} מועמדי YouTube נכשלו בהורדה או בהמרה`);

      const existingNames = await getYemotFolderFileNames(token, targetFolder);
      let maxNumber = -1;
      for (const name of existingNames) {
        const match = name.match(/^(\d{3,})\.wav$/i);
        if (match) maxNumber = Math.max(maxNumber, Number(match[1]));
      }
      const number = await supabase.reserveSongFileNumber(targetFolder, maxNumber + 1);
      remoteFileName = `${String(number).padStart(3, "0")}.wav`;

      console.log(`🎵 [Song] מעלה ${videoId} לתיקייה ${targetFolder} בשם ${remoteFileName}`);
      const form = new FormData();
      form.append("file", fs.createReadStream(tempWavPath), { filename: remoteFileName, contentType: "audio/wav" });
      const uploadUrl = `https://www.call2all.co.il/ym/api/UploadFile?${new URLSearchParams({
        token: String(token), path: `ivr2:/${targetFolder}/${remoteFileName}`
      }).toString()}`;
      const uploadRes = await axios.post(uploadUrl, form, {
        headers: form.getHeaders(), timeout: 45000, maxBodyLength: Infinity, maxContentLength: Infinity
      });
      if (uploadRes.data?.messageCode && String(uploadRes.data.messageCode) !== "0") {
        throw new Error(`Yemot upload error ${uploadRes.data.messageCode}: ${uploadRes.data.message || "unknown error"}`);
      }
      if (!uploadRes.data || (!uploadRes.data.path && !uploadRes.data.size)) throw new Error("ימות המשיח לא אישרה שהקובץ הועלה");
      yemotUploadConfirmed = true;

      if (quotaReservation && typeof quota.onUploadSuccess === "function") {
        quotaCommitted = await quota.onUploadSuccess(quotaReservation, {
          title: targetInput, fileName: remoteFileName, videoId, folder: targetFolder
        });
        if (!quotaCommitted) throw new Error("השיר הועלה לימות אך לא ניתן היה לשמור את מועד מימוש המכסה");
      }

      const saved = await supabase.saveSongCache({
        title: targetInput, youtubeVideoId: videoId, yemotFileName: remoteFileName, yemotFolder: targetFolder
      });
      if (!saved) throw new Error("השיר הועלה לימות אך לא נשמר ב-Supabase");
      if (resolveSongFlight) resolveSongFlight(true);
      yemotSongFolderCache.delete(targetFolder);
      console.log(`✅ [Song] נשמר בתיקייה ${targetFolder}: ${remoteFileName} | YouTube=${videoId} | ${Date.now() - stepStart}ms`);
      return remoteFileName;
    } catch (err) {
      if (quotaReservation && !quotaCommitted && !yemotUploadConfirmed && typeof quota.onUploadFailure === "function") {
        await Promise.resolve(quota.onUploadFailure(quotaReservation)).catch(() => {});
      }
      if (resolveSongFlight) resolveSongFlight(false);
      console.error(`❌ [Song Fail] נכשל אחרי ${Date.now() - stepStart}ms:`, safeErrorMeta(err));
      return false;
    } finally {
      if (sharedCacheKey && songUploadInFlight.get(sharedCacheKey) === songFlightPromise) songUploadInFlight.delete(sharedCacheKey);
      try {
        for (const name of fs.readdirSync(WORK_DIR)) {
          if (name.startsWith(path.basename(tempBase) + ".")) fs.unlinkSync(path.join(WORK_DIR, name));
        }
        if (tempWavPath && fs.existsSync(tempWavPath)) fs.unlinkSync(tempWavPath);
      } catch (cleanupError) {
        console.warn("⚠️ [Song Cleanup] כשל בניקוי קבצים זמניים:", safeErrorMeta(cleanupError));
      }
    }
  }

  async function addSongFavorite(token, phone, song) {
    if (!token || !phone || !song?.youtube_video_id || !/^\d{3,}\.wav$/i.test(String(song.yemot_file_name || ""))) {
      return { ok: false, reason: "invalid_song" };
    }
    const lockKey = `${String(phone)}:${String(song.youtube_video_id)}`;
    if (favoriteCopyInFlight.has(lockKey)) return favoriteCopyInFlight.get(lockKey);

    const task = (async () => {
      const existing = await supabase.getSongFavorite(phone, song.youtube_video_id);
      if (existing && String(existing.yemot_folder || "3") === "3" && await isYemotSongCached(token, "3", existing.file_name) === true) {
        return { ok: true, already: true, fileName: existing.file_name };
      }

      const sourceFolder = String(song.yemot_folder || "1");
      const favoritesFolder = "3";
      const sourceFileName = String(song.yemot_file_name);
      if (await isYemotSongCached(token, sourceFolder, sourceFileName) !== true) {
        return { ok: false, reason: "source_missing" };
      }

      const existingNames = await getYemotFolderFileNames(token, favoritesFolder);
      let maxNumber = -1;
      for (const name of existingNames) {
        const match = name.match(/^(\d{3,})\.wav$/i);
        if (match) maxNumber = Math.max(maxNumber, Number(match[1]));
      }
      const number = await supabase.reserveSongFileNumber(favoritesFolder, maxNumber + 1);
      const favoriteFileName = `${String(number).padStart(3, "0")}.wav`;

      const downloadUrl = `https://www.call2all.co.il/ym/api/DownloadFile?${new URLSearchParams({
        token: String(token), path: `ivr2:/${sourceFolder}/${sourceFileName}`
      }).toString()}`;
      const download = await axios.get(downloadUrl, {
        responseType: "arraybuffer", timeout: 20000,
        maxContentLength: 50 * 1024 * 1024, maxBodyLength: 50 * 1024 * 1024
      });
      const audioBuffer = Buffer.from(download.data || []);
      if (audioBuffer.length < 44) throw new Error("קובץ המקור ריק או פגום");

      const form = new FormData();
      form.append("file", audioBuffer, { filename: favoriteFileName, contentType: "audio/wav" });
      const uploadUrl = `https://www.call2all.co.il/ym/api/UploadFile?${new URLSearchParams({
        token: String(token), path: `ivr2:/${favoritesFolder}/${favoriteFileName}`
      }).toString()}`;
      const upload = await axios.post(uploadUrl, form, {
        headers: form.getHeaders(), timeout: 45000,
        maxBodyLength: Infinity, maxContentLength: Infinity
      });
      if (upload.data?.messageCode && String(upload.data.messageCode) !== "0") {
        throw new Error(`Yemot favorite upload error ${upload.data.messageCode}: ${upload.data.message || "unknown error"}`);
      }
      if (!upload.data || (!upload.data.path && !upload.data.size)) {
        throw new Error("ימות המשיח לא אישרה את העתקת קובץ המועדף");
      }

      const saved = await supabase.addSongFavorite(phone, song, favoriteFileName);
      if (!saved) throw new Error("קובץ המועדף הועלה אך לא נשמר ב-Supabase");
      yemotSongFolderCache.delete(favoritesFolder);
      console.log(`⭐ [Favorites] נשמר עותק ${favoriteFileName} עבור ${String(song.youtube_video_id)} (מקור ${sourceFileName})`);
      return { ok: true, already: false, fileName: favoriteFileName };
    })();

    favoriteCopyInFlight.set(lockKey, task);
    try { return await task; }
    catch (err) {
      console.error("❌ [Favorites] העתקת שיר למועדפים נכשלה:", safeErrorMeta(err));
      return { ok: false, reason: "copy_failed" };
    } finally {
      if (favoriteCopyInFlight.get(lockKey) === task) favoriteCopyInFlight.delete(lockKey);
    }
  }

  return {
    resolveYtDlp,
    ensureYtDlp,
    downloadAudioWithYtDlp,
    searchYoutubeVideoId,
    downloadAndUploadToYemot,
    isSongFileAvailable: isYemotSongCached,
    addSongFavorite
  };
}

module.exports = { createAudioService, createYoutubeService };
