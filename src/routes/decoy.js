"use strict";

// Decoy transfer endpoint — POST /decoy/transfer.
//
// A masked Yemot number (the decoy) has its root extension set to type=api
// pointing here. The server — and only the server — knows which real
// Yemot system to route the call to, and returns `routing_yemot=<target>`
// (Yemot internal routing between systems, no units). The target number
// never appears in code, in the repo, in a Yemot setting, or in any log.
//
// Privacy rules for this route (deliberate, do not "improve" by logging):
// - Mounted BEFORE the telemetry middleware, so no telemetry row is
//   recorded for it, and before the global body parsers (it uses its own
//   small parsers). No console.* call anywhere in this file.
// - No DB, file, or Supabase write of any kind.
// - Every failure returns the exact same generic `go_to_folder=hangup`
//   with HTTP 200 — no hint whether the secret, the DID, the extension,
//   or the User-Agent was wrong, so the endpoint cannot be used as an
//   oracle to probe for the target.
// - The secret and the target live only in the server .env
//   (DECOY_WEBHOOK_SECRET / DECOY_DID / DECOY_TARGET_SYSTEM), mode 600,
//   never in chat, never in GitHub, never in a Yemot ext.ini key other
//   than the api_add_0 value Yemot itself sends back per call.
//
// Authentication — ALL of these must pass together:
// 1. POST only.
// 2. User-Agent contains "yemot" (Yemot sends yemot-core-api/1.0).
//    Weak signal only — it is never the sole check.
// 3. The decoy webhook secret, compared with timingSafeEqual. It may
//    arrive as a header (x-webhook-secret / x-decoy-secret), as a named
//    body/query param (secret / decoy / api_add_0), or as the NAME of a
//    param (Yemot api_add_0=<secret> with no "=" sends the secret as a
//    bare token) — so keys and values are both scanned, without logging.
// 4. ApiDID and ApiRealDID must both equal DECOY_DID (normalized, so
//    972-prefixed forms match). Both are set by Yemot server-side; a
//    caller cannot forge them from the handset.
// 5. ApiExtension must be the decoy root ("", "/", "0" or "root").
//
// If the server is down there is deliberately NO fallback to a plain
// transfer extension: such a fallback would need the target written in
// a Yemot ext.ini and would defeat the whole masking. Fail-closed.

const ROOT_EXTENSIONS = new Set(["", "/", "0", "root"]);

function collectSecretCandidates(params, req) {
  const candidates = [];
  const headerSecret =
    (typeof req.get === "function" &&
      (req.get("x-webhook-secret") || req.get("x-decoy-secret"))) ||
    "";
  if (headerSecret) candidates.push(headerSecret);
  for (const [key, value] of Object.entries(params || {})) {
    if (typeof key === "string" && key) candidates.push(key);
    if (typeof value === "string" && value) candidates.push(value);
  }
  return candidates;
}

function createDecoyTransferHandler(deps) {
  const { getSecret, getDecoyDid, getTargetSystem, normalizePhone, safeEqualSecret } = deps;

  function sendHangup(res) {
    res.set("Content-Type", "text/plain; charset=utf-8");
    return res.send("go_to_folder=hangup");
  }

  return function decoyTransferHandler(req, res) {
    try {
      if (req.method !== "POST") return sendHangup(res);
      const userAgent = String((typeof req.get === "function" && req.get("user-agent")) || "");
      if (!/yemot/i.test(userAgent)) return sendHangup(res);
      const params = { ...(req.query || {}), ...(req.body || {}) };
      const secret = String(getSecret() || "");
      if (!secret) return sendHangup(res);
      const supplied = collectSecretCandidates(params, req);
      if (!supplied.some((candidate) => safeEqualSecret(secret, candidate))) {
        return sendHangup(res);
      }
      const decoyDid = normalizePhone(getDecoyDid());
      if (!decoyDid) return sendHangup(res);
      const did = normalizePhone(params.ApiDID || "");
      const realDid = normalizePhone(params.ApiRealDID || "");
      if (did !== decoyDid || realDid !== decoyDid) return sendHangup(res);
      const extension = String(params.ApiExtension ?? "").trim();
      if (!ROOT_EXTENSIONS.has(extension)) return sendHangup(res);
      const target = String(getTargetSystem() || "").replace(/\D/g, "");
      if (!target) return sendHangup(res);
      res.set("Content-Type", "text/plain; charset=utf-8");
      return res.send(`routing_yemot=${target}`);
    } catch (_) {
      return sendHangup(res);
    }
  };
}

module.exports = { createDecoyTransferHandler, ROOT_EXTENSIONS };
