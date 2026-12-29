"use strict";

// Unified trial gate for extensions 1-5 + Yemot clearing hook.
//
// GET /trial/check — JSON, webhook-secret protected. Any server in the
// system (Roni itself, chaiim-boot for songs/gemara/nav) asks here
// whether a number may continue, and reports the seconds since its
// previous turn so the ONE shared counter accumulates across
// extensions. Fail-open: any read error returns allowed=true.
//
// GET|POST /trial/gate — Yemot api format, webhook-secret protected.
// Entry gate for the playfile extensions (news 2, podcasts 4, info 5),
// whose menus moved one level down (2/0, 4/0, 5/0). Allowed callers
// go straight to the menu; blocked callers hear the tasting-day
// message (cash only since 2026-12-27: card clearing removed,
// subscription is 18 NIS/month in cash via the system admin, cash
// subscribers are managed in extension 9/3/4) with a keypad: 2 = hear
// the instructions again, 0 / timeout = goodbye. There is no payment
// key: a blocked caller who wants to subscribe contacts the admin.
//
// Trial (2026-12-27): songs (3), podcasts (4) and info (5) are
// subscriber-only during the trial. A trial caller entering them
// hears the locked message instead of the tasting-day message
// (trial minutes left, extension locked): 2 = hear it again,
// 0 = back to the main menu. GET /trial/check reports this as
// locked=true so the songs client (chaiim-boot) can play the same
// message; exhaustion still wins over locked everywhere.
//
// Root gate (SHL=root): the root folder itself becomes an api
// extension pointing here, so an expired caller hears the tasting-day
// message IMMEDIATELY on entry, before any menu. Allowed callers do
// NOT get go_to_folder=/ — root IS the api extension, so that would
// re-enter the gate forever. Instead the gate serves the root menu
// itself: it plays the Muse-voice menu file (f-M1000, same file the
// native menu played) inside a digit read and routes the pressed
// digit to /0-/9, exactly like the native menu did. Blocked callers
// get the same trial-end keypad, plus a silent safety valve: 9/2 and
// 9/3 still route to voicemail/answers (both whitelist-only in Yemot, so a
// non-owner pressing them is hung up by the whitelist exactly as
// from the native menu, while the owner always reaches them even if
// exemption were misconfigured). Every failure path at root fails
// open to the menu — a gate error must never silence the whole line,
// and 9/2, 9/3 must never be blocked.
//
// POST /billing/yemot — webhook-secret protected. Called by the
// payment poller when Yemot writes a successful deal to the payment
// extension's LogCreditCardOK report: adds the number as a subscriber
// for one month (paymentStatus "paid", source "yemot-keva"), or
// extends an existing subscriber's paid month. Idempotent per Yemot
// approval number (stored in the subscriber row's notes); a repeated
// delivery never extends the month twice. Never accepts or logs card
// data — phone + approval number only.

const {
  getTrialConfig, endMessage, paymentRepeatMessage, goodbyeMessage,
  lockedMessage
} = require("../utils/trial");
const { normalizeSubscriberPhone } = require("../utils/subscribers");

// Where the gate sends an allowed caller: the menu that moved down.
// News (2) goes straight to the all-news playfile /2/0/1/1 (2026-12-29,
// vm-45): pressing 2 enters the news directly, no menu in between.
// # during playback goes back up to the /2/0/1 menu, * to the root.
const GATE_MENU_FOLDERS = { 2: "/2/0/1/1", 4: "/4/0", 5: "/5/0" };

// Root gate: SHL value the root api extension sends (api_add_0=SHL=root).
const ROOT_GATE_SHL = "root";
// Muse-voice main-menu file in the root folder (same file the native
// menu played). Referenced as f-M1000: a file in the current extension.
const ROOT_MENU_FILE = "M1000";
// Seconds the menu read waits for a digit after the file ends. The
// native menu had timeout=1; the file itself is interruptible by
// keypress, so this only bounds the silence after it.
const ROOT_MENU_TIMEOUT_SECONDS = 10;
// How many times the menu is (re)played before a silent caller is
// hung up with goodbye (round 1 = entry, round 2 = one replay).
const ROOT_MENU_MAX_ROUNDS = 2;
// Root-menu digit -> folder. 0 is the admin_login extension, exactly
// as the native menu routed it (root had Admin=0, sub-extension 0).
// 6/7/8 moved under the admin menu (9) on 2026-12-27: 6 -> 9/1
// (Gemini bot), 7 -> 9/2 (voicemail), 8 -> 9/3 (answers).
const ROOT_DIGIT_FOLDERS = {
  0: "/0", 1: "/1", 2: "/2", 3: "/3", 4: "/4",
  5: "/5", 6: "/9/1", 7: "/9/2", 8: "/9/3", 9: "/9"
};

function createTrialGateHandler(deps) {
  const {
    trialStore, supabase, isAuthorized, normalizePhone, sanitizeYemotText
  } = deps;

  const clean = (text, max = 500) => sanitizeYemotText(text, max);

  function sendGoTo(res, folder) {
    // Folders are 1-4 numeric levels (e.g. /2, /2/0, /2/0/1/1).
    const safe = /^\/[0-9]+(\/[0-9]+){0,3}$/.test(String(folder || ""))
      ? String(folder)
      : "/";
    res.set("Content-Type", "text/plain; charset=utf-8");
    return res.send(`go_to_folder=${safe}`);
  }

  function sendHangup(res, text) {
    res.set("Content-Type", "text/plain; charset=utf-8");
    return res.send(`id_list_message=t-${clean(text)}&go_to_folder=hangup`);
  }

  // Proven keypad shape (trial-end prompt in voice.js, subs-admin.js):
  // read=t-<text>=<var>,,1,1,<timeout>,No,no,no,,<allowed>,,Ok,<none>
  function sendKeypad(res, text, varName, allowed, timeoutSeconds = 20, noneValue = "end") {
    const safeVar = /^[A-Za-z][A-Za-z0-9_]*$/.test(String(varName || "")) ? String(varName) : "key1";
    const digits = (Array.isArray(allowed) ? allowed : ["1", "0"])
      .map((d) => String(d).trim())
      .filter((d) => /^[0-9*#]$/.test(d))
      .join(".") || "1.0";
    const timeout = Math.max(3, Math.min(120, Number.parseInt(timeoutSeconds, 10) || 20));
    const none = /^[A-Za-z0-9_#*]+$/.test(String(noneValue || "")) ? String(noneValue) : "end";
    res.set("Content-Type", "text/plain; charset=utf-8");
    return res.send(
      "read=t-" + clean(text) + "=" +
      [safeVar, "", "1", "1", String(timeout), "No", "no", "no", "", digits, "", "Ok", none].join(",")
    );
  }

  function highestParamIndex(params, base) {
    let best = 0;
    for (const key of Object.keys(params || {})) {
      const m = /^([A-Za-z]+)(\d+)$/.exec(key);
      if (m && m[1] === base) best = Math.max(best, parseInt(m[2], 10) || 0);
    }
    return best;
  }

  const gateKeySeq = new Map(); // phone -> counter for fresh keypad vars
  const rootKeySeq = new Map(); // phone -> counter for fresh root-menu vars
  // What the most recent keypad for this phone was: "end" (tasting-day
  // message) or "locked" (subscriber-only message for songs/podcasts/info).
  // Yemot sends EVERY read variable collected so far in the call, so
  // the keypad kind cannot be told from the var name alone — the most
  // recent issue wins. Missing entry (e.g. after a restart) falls
  // back to "end": a locked-prompt keypress then hangs up instead of
  // routing to the menu, never the other way round.
  const gateKeyKind = new Map(); // phone -> "end" | "locked"

  // Root menu, served by the gate itself: play the Muse-voice menu
  // file (f-M1000, interruptible by keypress — proven shape, songs
  // playback read) and collect one digit. Fresh var per round, only
  // the highest round is ever read.
  function sendRootMenu(res, phone) {
    const key = phone || "unknown";
    const seq = (rootKeySeq.get(key) || 0) + 1;
    rootKeySeq.set(key, seq);
    res.set("Content-Type", "text/plain; charset=utf-8");
    return res.send(
      "read=f-" + ROOT_MENU_FILE + "=rootKey" + seq + "," +
      ["", "1", "1", String(ROOT_MENU_TIMEOUT_SECONDS), "No", "no", "no",
       "", "0.1.2.3.4.5.6.7.8.9.*.#", "", "Ok", "end"].join(",")
    );
  }

  // ---- GET /trial/check (JSON) ----
  async function checkHandler(req, res) {
    if (!isAuthorized(req)) return res.status(403).type("text/plain").send("forbidden");
    const phone = normalizePhone(req.query.phone || req.body?.phone || "");
    if (!phone) return res.status(400).json({ ok: false, error: "valid phone required" });
    const ext = String(req.query.ext || req.body?.ext || "");
    const elapsed = Number.parseInt(String(req.query.elapsed ?? req.body?.elapsed ?? "0"), 10) || 0;
    try {
      const result = await trialStore.checkTrial(phone, {
        elapsedSeconds: elapsed, ext: ext || null
      });
      const config = getTrialConfig();
      return res.json({
        ok: true, phone, ext: ext || null,
        allowed: result.allowed,
        locked: Boolean(result.locked),
        subscribed: result.subscribed,
        exempt: result.exempt,
        remainingSeconds: result.remainingSeconds,
        usedSeconds: result.usedSeconds,
        limitSeconds: config.limitSeconds,
        priceNis: config.priceNis,
        warningDue: result.warningDue,
        failOpen: result.failOpen,
        subscriberExpiredReason: result.subscriberExpiredReason
      });
    } catch (err) {
      // Fail open: a gate error must never cut a call off.
      console.error("❌ [Trial check] fail-open:", err instanceof Error ? err.message.slice(0, 200) : "unknown error");
      const config = getTrialConfig();
      return res.json({
        ok: true, phone, ext: ext || null, allowed: true,
        locked: false,
        subscribed: false, exempt: false,
        remainingSeconds: config.limitSeconds, usedSeconds: 0,
        limitSeconds: config.limitSeconds, priceNis: config.priceNis,
        warningDue: false, failOpen: true, subscriberExpiredReason: null
      });
    }
  }

  // ---- GET|POST /trial/gate (Yemot api format) ----
  async function gateHandler(req, res) {
    try {
      if (!isAuthorized(req)) return res.status(403).type("text/plain").send("forbidden");
      const params = { ...(req.query || {}), ...(req.body || {}) };
      const phone = normalizePhone(params.ApiPhone || params.phone);
      const ext = String(params.SHL || params.ext || "").trim();
      const isRoot = ext === ROOT_GATE_SHL;
      const menuFolder = GATE_MENU_FOLDERS[ext];
      if (!menuFolder && !isRoot) return sendHangup(res, "השלוחה לא מוגדרת. נא לפנות למנהל המערכת");
      const config = getTrialConfig();
      // Root without a caller number cannot be trial-checked (the trial
      // is keyed by number) and must not cut the whole line off for
      // hidden-number callers: fail open to the menu. (Extension gates
      // keep the hangup: they have a menu to fall back to, root does not.)
      if (!phone) {
        if (isRoot) return sendRootMenu(res, "unknown");
        return sendHangup(res, "לא זיהיתי מספר טלפון תקין. נא לפנות למנהל המערכת");
      }

      // Root-menu digit pressed on an earlier round. The caller already
      // passed the gate to hear the menu, so route it — never re-gate.
      if (isRoot) {
        const rootRound = Math.max(1, highestParamIndex(params, "rootKey"));
        const rootPressed = String(params[`rootKey${rootRound}`] || "").trim();
        if (rootPressed) {
          if (rootPressed === "end") {
            // Timeout: one replay, then goodbye — a silent caller must
            // not loop the menu forever.
            if (rootRound >= ROOT_MENU_MAX_ROUNDS) return sendHangup(res, goodbyeMessage());
            return sendRootMenu(res, phone);
          }
          if (ROOT_DIGIT_FOLDERS[rootPressed]) return sendGoTo(res, ROOT_DIGIT_FOLDERS[rootPressed]);
          // * / # at root: up/root — there is nowhere above root, so
          // replay the menu (same as the native menu staying put).
          if (rootPressed === "*" || rootPressed === "#") return sendRootMenu(res, phone);
          return sendHangup(res, goodbyeMessage());
        }
      }

      // Key press on the blocked/locked prompt. Fresh var per round
      // (gateKeyN), only the highest round is ever read. Cash only
      // since 2026-12-27 (card clearing removed): on the tasting-day
      // prompt, 2 = hear the instructions again, any other key
      // (0 / timeout "end", or a stale 1) = polite goodbye. On the
      // locked prompt (songs/podcasts/info), 2 = hear it
      // again, 0 = back to the main menu, anything else = goodbye.
      // The prompt kind is the most recently issued keypad for this
      // phone (gateKeyKind); a missing entry means "end".
      const round = Math.max(1, highestParamIndex(params, "gateKey"));
      const pressed = String(params[`gateKey${round}`] || "").trim();
      if (pressed) {
        const kind = gateKeyKind.get(phone) || "end";
        if (pressed === "2") {
          const seq = (gateKeySeq.get(phone) || 0) + 1;
          gateKeySeq.set(phone, seq);
          if (kind === "locked") {
            gateKeyKind.set(phone, "locked");
            return sendKeypad(res, lockedMessage(config, ext), `gateKey${seq}`, ["2", "0"], 20, "end");
          }
          gateKeyKind.set(phone, "end");
          return sendKeypad(res, paymentRepeatMessage(config), `gateKey${seq}`, isRoot ? ["2", "0", "7", "8"] : ["2", "0"], 20, "end");
        }
        // Locked prompt: 0 returns to the main menu.
        if (kind === "locked" && pressed === "0") return sendGoTo(res, "/");
        // Root safety valve: 9/2, 9/3 (voicemail/answers) are never blocked.
        // Both are whitelist-only in Yemot, so a non-owner pressing
        // them is hung up by the whitelist exactly as from the native
        // menu; the owner reaches them even if exemption were
        // misconfigured. Other extensions keep the plain hangup.
        if (isRoot && pressed === "7") return sendGoTo(res, "/9/2");
        if (isRoot && pressed === "8") return sendGoTo(res, "/9/3");
        return sendHangup(res, goodbyeMessage());
      }

      let result;
      try {
        result = await trialStore.checkTrial(phone, { elapsedSeconds: 0, ext });
      } catch (err) {
        console.error("❌ [Trial gate] fail-open:", err instanceof Error ? err.message.slice(0, 200) : "unknown error");
        // Fail open to the menu at root — NEVER go_to_folder=/ here:
        // root IS the api extension, so that would re-enter the gate.
        if (isRoot) return sendRootMenu(res, phone);
        return sendGoTo(res, menuFolder);
      }
      if (result.allowed) {
        // Allowed at root: serve the menu (see header comment — no
        // go_to_folder=/, it would loop). No playfile session at root:
        // the menu itself is not metered, the extension gates meter.
        if (isRoot) return sendRootMenu(res, phone);
        if (!result.subscribed && !result.exempt) {
          trialStore.openPlayfileSession(phone, ext);
        }
        return sendGoTo(res, menuFolder);
      }
      // Trial: a trial caller entering songs (3), podcasts (4) or
      // info (5) hears the locked message, not the tasting-day message —
      // they still have trial minutes, those extensions are just
      // subscriber-only. No playfile session opens, no time is
      // consumed (the store already skipped the elapsed add).
      if (result.locked) {
        const seq = (gateKeySeq.get(phone) || 0) + 1;
        gateKeySeq.set(phone, seq);
        gateKeyKind.set(phone, "locked");
        return sendKeypad(res, lockedMessage(config, ext), `gateKey${seq}`, ["2", "0"], 20, "end");
      }
      const seq = (gateKeySeq.get(phone) || 0) + 1;
      gateKeySeq.set(phone, seq);
      gateKeyKind.set(phone, "end");
      const endText = result.subscriberExpiredReason
        ? (() => {
            const { expiredEndMessage } = require("../utils/trial");
            return expiredEndMessage(config, result.subscriberExpiredReason);
          })()
        : endMessage(config);
      return sendKeypad(res, endText, `gateKey${seq}`, isRoot ? ["2", "0", "7", "8"] : ["2", "0"], 20, "end");
    } catch (err) {
      console.error("❌ [Trial gate]", err instanceof Error ? err.message.slice(0, 200) : "unknown error");
      // Fail open even on an unexpected error: a gate crash must not
      // silence a whole extension. The menu is the safe fallback.
      try {
        const ext = String((req.query || {}).SHL || (req.body || {}).SHL || "");
        // Root again: fail open to the menu, never go_to_folder=/.
        if (ext === ROOT_GATE_SHL) {
          const qp = req.query || {};
          const bp = req.body || {};
          const phone = normalizePhone(qp.ApiPhone || bp.ApiPhone || qp.phone || bp.phone || "");
          return sendRootMenu(res, phone || "unknown");
        }
        return sendGoTo(res, GATE_MENU_FOLDERS[ext] || "/");
      } catch (_) {
        return res.status(500).type("text/plain").send("error");
      }
    }
  }

  // ---- POST /billing/yemot (Yemot keva success -> subscriber) ----
  async function billingYemotHandler(req, res) {
    if (!isAuthorized(req)) return res.status(403).type("text/plain").send("forbidden");
    const body = req.body || {};
    const phone = normalizeSubscriberPhone(body.phone || "");
    const approval = String(body.approval || "").trim().slice(0, 40);
    if (!phone || !approval) {
      return res.status(400).json({ ok: false, error: "valid phone and approval required" });
    }
    const approvalTag = `yemot:${approval}`;
    try {
      const existing = await supabase.getSubscriber(phone);
      if (existing && String(existing.notes || "").includes(approvalTag)) {
        return res.json({ ok: true, alreadyProcessed: true, subscriber: existing });
      }
      let row;
      if (!existing) {
        row = await supabase.addSubscriber(phone, {
          notes: approvalTag, source: "yemot-keva", paymentStatus: "paid"
        });
        if (!row) return res.status(500).json({ ok: false, error: "could not add subscriber" });
        return res.json({ ok: true, alreadyProcessed: false, subscriber: row });
      }
      row = await supabase.recordPaymentSuccess(phone, { source: "yemot-keva" });
      if (!row) return res.status(500).json({ ok: false, error: "could not record payment" });
      if (typeof supabase.appendSubscriberNote === "function") {
        await supabase.appendSubscriberNote(phone, approvalTag);
        const refreshed = await supabase.getSubscriber(phone);
        if (refreshed) row = refreshed;
      }
      return res.json({ ok: true, alreadyProcessed: false, subscriber: row });
    } catch (err) {
      console.error("❌ [Billing yemot]", err instanceof Error ? err.message.slice(0, 200) : "unknown error");
      return res.status(500).json({ ok: false, error: "billing hook failed" });
    }
  }

  return { checkHandler, gateHandler, billingYemotHandler, GATE_MENU_FOLDERS };
}

module.exports = { createTrialGateHandler, GATE_MENU_FOLDERS, ROOT_GATE_SHL, ROOT_DIGIT_FOLDERS, ROOT_MENU_FILE };
