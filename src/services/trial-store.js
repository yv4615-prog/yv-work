"use strict";

// Shared free-trial store for the WHOLE system (extensions 1-5).
//
// One 10-minute trial per phone number, cumulative across Roni (1),
// news (2), songs (3), podcasts (4) and info (5). One subscription
// (18 NIS/month) opens everything; owner/admins and TRIAL_EXEMPT_PHONES
// are exempt. This module is the single owner of trial records so the
// Roni voice flow, GET /trial/check and GET /trial/gate can never drift
// apart (previously the cache lived inside routes/voice.js only).
//
// Partial trial (2026-12-27): Roni (1), news (2) and info (5) are
// open during the trial; songs (3) and podcasts (4) are
// subscriber-only — a trial caller entering them is locked out
// (allowed=false, locked=true) WITHOUT consuming trial time.
// Exhaustion still wins: a caller with no trial left hears the
// tasting-day message, not the locked message.
//
// Accounting rules:
// - API extensions (Roni turns, songs/info turns via /trial/check):
//   the caller reports the seconds since its previous turn
//   (`elapsedSeconds`, capped at 240s per turn, same cap Roni uses for
//   the gap between its own webhook turns).
// - Playfile extensions (news/podcasts/info menus, via /trial/gate):
//   the gate records session_start on entry and closes the session
//   lazily on the next check for that number (any extension), adding
//   the elapsed time with a per-session cap of 600s (10 minutes).
//   Sessions live in memory; a server restart loses open sessions,
//   which only ever under-counts (fail-open direction).
// - A read error never blocks a caller: the check fails open
//   (allowed=true, failOpen=true) and the next refresh retries.

const {
  getTrialConfig, emptyTrialRecord, normalizeTrialRecord, trialState,
  turnDeltaSeconds, isTrialLockedExt
} = require("../utils/trial");
const { subscriberExpiredReason } = require("../utils/subscribers");

const TRIAL_CACHE_TTL_MS = 60 * 1000;
const TURN_CAP_SECONDS = 240;
const PLAYFILE_SESSION_CAP_SECONDS = 600;

function createTrialStore(deps = {}) {
  const { supabase, safeErrorMeta = () => ({}) } = deps;

  // In-memory cache is authoritative while the process lives; Supabase
  // is the durable store across restarts. Saves are fire-and-forget so
  // trial accounting never adds latency to an answer.
  const trialCache = new Map(); // phone -> record
  const trialCacheAt = new Map(); // phone -> last load/refresh ms
  const trialActiveCalls = new Map(); // callKey -> { phone, lastAt }
  const playfileSessions = new Map(); // phone -> { ext, startedAtMs }

  async function loadTrialRecordInternal(phone) {
    const cached = trialCache.get(phone);
    const cachedAt = trialCacheAt.get(phone) || 0;
    if (cached && Date.now() - cachedAt < TRIAL_CACHE_TTL_MS) {
      return { record: cached, loadFailed: false };
    }
    let record;
    let loadFailed = false;
    try {
      const stored = typeof supabase.getTrialUsage === "function"
        ? await supabase.getTrialUsage(phone)
        : null;
      record = normalizeTrialRecord(stored);
      if (cached) {
        record.usedSeconds = Math.max(record.usedSeconds, cached.usedSeconds);
        record.welcomed = record.welcomed || cached.welcomed;
        record.warned = record.warned || cached.warned;
      }
    } catch (err) {
      // Fail open: ban/consent checks already fail closed on DB errors,
      // so a trial-only read failure must not break the call.
      console.warn("⚠️ [Trial] טעינת ניסיון נכשלה, ממשיך בלי חסימה:", safeErrorMeta(err));
      loadFailed = true;
      record = cached || emptyTrialRecord();
    }
    // Subscriber validity is re-checked on every refresh (at most once
    // a minute per caller): the trial record's `subscribed` flag is only
    // a cache set at add/remove time. A subscription whose month ended,
    // or whose monthly charge failed / was cancelled, stops exempting
    // the caller here — the caller falls back to the remaining trial
    // minutes, and hears why at the start of the call.
    if (record.subscribed && typeof supabase.getSubscriber === "function") {
      try {
        const row = await supabase.getSubscriber(phone);
        const reason = row ? subscriberExpiredReason(row) : null;
        if (row && reason) {
          record.subscribed = false;
          record.subscriberExpired = true;
          record.subscriberExpiredReason = reason;
          persistTrialRecord(phone, record);
        } else if (!row) {
          // No subscriber row at all (removed out-of-band): same lapse
          // as an expired subscription, reason 'removed', so the
          // caller hears the expired message instead of the generic
          // trial-end message.
          record.subscribed = false;
          record.subscriberExpired = true;
          record.subscriberExpiredReason = "removed";
          persistTrialRecord(phone, record);
        }
      } catch (err) {
        // Fail open on a transient DB error: do not cut off a paying
        // caller because one read failed. The next refresh retries.
        console.warn("⚠️ [Trial] בדיקת מנוי נכשלה, ממשיך כמנוי:", safeErrorMeta(err));
        loadFailed = true;
      }
    }
    trialCache.set(phone, record);
    trialCacheAt.set(phone, Date.now());
    return { record, loadFailed };
  }

  async function loadTrialRecord(phone) {
    const { record } = await loadTrialRecordInternal(phone);
    return record;
  }

  function persistTrialRecord(phone, record) {
    record.updatedAt = new Date().toISOString();
    trialCache.set(phone, record);
    trialCacheAt.set(phone, Date.now());
    if (typeof supabase.saveTrialUsage === "function") {
      Promise.resolve(supabase.saveTrialUsage(phone, record)).catch(() => {});
    }
  }

  // Roni turn tracking: elapsed seconds since the previous turn of the
  // same call, capped so a line left open cannot burn the whole trial
  // in one gap. Returns 0 on the first turn of a call.
  function noteApiTurn(phone, callKey, nowMs = Date.now()) {
    const key = String(callKey || `phone:${phone}`);
    const previousTurn = trialActiveCalls.get(key);
    let delta = 0;
    if (previousTurn && previousTurn.phone === phone) {
      delta = turnDeltaSeconds(previousTurn.lastAt, nowMs, TURN_CAP_SECONDS);
    }
    trialActiveCalls.set(key, { phone, lastAt: nowMs });
    if (trialActiveCalls.size > 5000) {
      for (const [k, entry] of trialActiveCalls) {
        if (nowMs - entry.lastAt > 30 * 60 * 1000) trialActiveCalls.delete(k);
      }
    }
    return delta;
  }

  // Close an open playfile session for this number, adding its elapsed
  // time (per-session cap) to the trial record. Called lazily on every
  // check for the number, whatever extension the check came from.
  // Returns the seconds added (0 when no session was open).
  async function closePlayfileSession(phone, config, nowMs = Date.now()) {
    const session = playfileSessions.get(phone);
    if (!session) return 0;
    playfileSessions.delete(phone);
    const elapsed = Math.max(
      0,
      Math.min(
        Math.round((nowMs - session.startedAtMs) / 1000),
        PLAYFILE_SESSION_CAP_SECONDS
      )
    );
    if (elapsed <= 0) return 0;
    const { record } = await loadTrialRecordInternal(phone);
    if (!record.subscribed) {
      record.usedSeconds += elapsed;
      persistTrialRecord(phone, record);
    }
    return elapsed;
  }

  function openPlayfileSession(phone, ext, nowMs = Date.now()) {
    playfileSessions.set(phone, { ext: String(ext), startedAtMs: nowMs });
  }

  function hasPlayfileSession(phone) {
    return playfileSessions.has(phone);
  }

  // The one shared check. `elapsedSeconds` is the caller's own turn
  // delta (API extensions); playfile gates pass 0 and rely on the
  // lazy session close above. `countElapsed` lets Roni keep its
  // consent rule (time counts only after consent) — other extensions
  // count every turn.
  async function checkTrial(phone, options = {}) {
    const config = options.config || getTrialConfig();
    const elapsedSeconds = Math.max(
      0,
      Math.min(
        Math.round(Number(options.elapsedSeconds) || 0),
        TURN_CAP_SECONDS
      )
    );
    const nowMs = options.nowMs || Date.now();
    const exempt = config.exemptPhones.has(phone);
    if (!config.enabled || exempt) {
      return {
        allowed: true, locked: false, subscribed: false, exempt,
        remainingSeconds: config.limitSeconds, usedSeconds: 0,
        warningDue: false, failOpen: false, record: null, state: null,
        subscriberExpiredReason: null
      };
    }
    // A playfile session left open by an earlier entry closes here,
    // whatever extension this check came from.
    await closePlayfileSession(phone, config, nowMs);
    const { record, loadFailed } = await loadTrialRecordInternal(phone);
    if (record.subscribed) {
      return {
        allowed: true, locked: false, subscribed: true, exempt: false,
        remainingSeconds: config.limitSeconds - Math.min(record.usedSeconds, config.limitSeconds),
        usedSeconds: record.usedSeconds, warningDue: false,
        failOpen: loadFailed, record,
        state: trialState(record, config),
        subscriberExpiredReason: null
      };
    }
    if (options.countElapsed !== false && !isTrialLockedExt(options.ext) && elapsedSeconds > 0) {
      record.usedSeconds += elapsedSeconds;
      persistTrialRecord(phone, record);
    }
    const state = trialState(record, config);
    // Locked (partial trial): songs (3) / podcasts (4) for a trial
    // caller. Exhaustion wins over locked, so a caller with no trial
    // left hears the tasting-day message. A locked caller consumes
    // no trial time (elapsed was not added above).
    const locked = isTrialLockedExt(options.ext) && !state.exhausted;
    return {
      allowed: !state.exhausted && !locked, locked,
      subscribed: false, exempt: false,
      remainingSeconds: state.remainingSeconds,
      usedSeconds: state.usedSeconds,
      warningDue: locked ? false : state.warningDue,
      failOpen: loadFailed, record, state,
      subscriberExpiredReason: record.subscriberExpired
        ? record.subscriberExpiredReason
        : null
    };
  }

  return {
    loadTrialRecord,
    persistTrialRecord,
    noteApiTurn,
    closePlayfileSession,
    openPlayfileSession,
    hasPlayfileSession,
    checkTrial,
    // Test/support hooks (same process only).
    _cache: trialCache,
    _sessions: playfileSessions,
    _activeCalls: trialActiveCalls
  };
}

module.exports = {
  createTrialStore,
  TRIAL_CACHE_TTL_MS,
  TURN_CAP_SECONDS,
  PLAYFILE_SESSION_CAP_SECONDS
};
