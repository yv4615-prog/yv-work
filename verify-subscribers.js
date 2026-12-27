// Subscriber verification on chaim-roni (run on the VM only).
// Reads secrets from /home/ubuntu/yv-work/.env, never prints them.
// Test number 0500000001 is added, exercised, removed, and deleted.
"use strict";

const fs = require("fs");

const envText = fs.readFileSync("/home/ubuntu/yv-work/.env", "utf8");
for (const line of envText.split("\n")) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
}

const BASE = "http://127.0.0.1:10000";
const SECRET = process.env.BOT_WEBHOOK_SECRET;
const TOKEN = process.env.YM_API_TOKEN;
const TEST_PHONE = "0500000001";
const supabase = require("/home/ubuntu/yv-work/src/services/supabase.js");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, p, body) {
  const res = await fetch(BASE + p, {
    method,
    headers: { "x-webhook-secret": SECRET, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) {}
  return { status: res.status, json, text };
}

async function webhook(phone, callId) {
  const params = new URLSearchParams({ ApiPhone: phone, token: TOKEN, ApiCallId: callId });
  const res = await fetch(BASE + "/?" + params.toString(), {
    method: "POST",
    headers: { "x-webhook-secret": SECRET }
  });
  return { status: res.status, text: await res.text() };
}

async function supabaseDelete(path) {
  const url = String(process.env.SUPABASE_URL || "").replace(/\/+$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return "skipped";
  try {
    const res = await fetch(`${url}/rest/v1/${path}`, {
      method: "DELETE",
      headers: { apikey: key, Authorization: `Bearer ${key}` }
    });
    return String(res.status);
  } catch (err) {
    return "error:" + String(err.message).slice(0, 60);
  }
}

(async () => {
  const results = [];
  const check = (name, ok, extra = "") => {
    results.push(ok);
    console.log((ok ? "PASS " : "FAIL ") + name + (extra ? " :: " + extra : ""));
  };

  // 0. admin routes reject unauthenticated calls
  const noAuth = await fetch(BASE + "/admin/subscribers");
  check("list without secret -> 403", noAuth.status === 403);

  // 1. add
  let r = await api("POST", "/admin/subscribers", { phone: TEST_PHONE, notes: "test", source: "api-test" });
  check("add subscriber", r.status === 200 && r.json?.subscriber?.status === "active", "http=" + r.status);

  // 2. check
  r = await api("GET", `/admin/subscribers/check?phone=${TEST_PHONE}`);
  check("check subscribed=true", r.status === 200 && r.json?.subscribed === true);

  // 3. list
  r = await api("GET", "/admin/subscribers");
  check("list contains test number", r.status === 200 && r.json?.subscribers?.some((s) => s.phone === TEST_PHONE));

  // 4. exhaust the trial while subscribed (add already set subscribed=true)
  const rec = await supabase.getTrialUsage(TEST_PHONE);
  check("trial record exists after add", Boolean(rec));
  await supabase.saveTrialUsage(TEST_PHONE, {
    usedSeconds: 600, welcomed: true, warned: true, subscribed: true,
    firstSeenAt: rec?.firstSeenAt || new Date().toISOString()
  });
  const rec2 = await supabase.getTrialUsage(TEST_PHONE);
  check("trial record exhausted+subscribed", rec2?.used_seconds === 600 || rec2?.usedSeconds === 600);

  // 5. webhook as subscriber with exhausted trial -> must NOT get the end message
  let w = await webhook(TEST_PHONE, "test-sub-1");
  check("subscriber + exhausted trial: no end message", w.status === 200 && !w.text.includes("הניסיון החינם שלך הסתיים"), w.text.slice(0, 140));
  check("subscriber: no trial welcome", !w.text.includes("דקות ניסיון חינם"));

  // 6. remove
  r = await api("DELETE", `/admin/subscribers?phone=${TEST_PHONE}`);
  check("remove subscriber", r.status === 200 && r.json?.subscribed === false, "http=" + r.status);
  r = await api("GET", `/admin/subscribers/check?phone=${TEST_PHONE}`);
  check("check subscribed=false", r.status === 200 && r.json?.subscribed === false);

  // 7. wait for the 60s trial-cache TTL, then the same exhausted number
  //    must now hear the trial-end message (control case)
  console.log("waiting 65s for trial cache refresh...");
  await sleep(65000);
  w = await webhook(TEST_PHONE, "test-sub-2");
  check("non-subscriber + exhausted trial: end message shown", w.status === 200 && w.text.includes("הניסיון החינם שלך הסתיים"), w.text.slice(0, 140));

  // 8. cleanup: delete the test number's trial + subscriber rows
  const d1 = await supabaseDelete(`trial_usage?phone=eq.${TEST_PHONE}`);
  const d2 = await supabaseDelete(`memory_facts?phone=eq.${TEST_PHONE}&category=in.(trial_usage,subscriber)`);
  console.log("cleanup deletes:", d1, d2);

  // 9. final list check
  r = await api("GET", "/admin/subscribers");
  check("test number gone from list", r.status === 200 && !r.json?.subscribers?.some((s) => s.phone === TEST_PHONE));
  r = await api("GET", `/admin/subscribers/check?phone=${TEST_PHONE}`);
  check("final check subscribed=false", r.status === 200 && r.json?.subscribed === false);

  const passed = results.filter(Boolean).length;
  console.log(`DONE ${passed}/${results.length} passed`);
  process.exit(passed === results.length ? 0 : 1);
})().catch((err) => {
  console.error("SCRIPT ERROR", String(err && err.message).slice(0, 200));
  process.exit(1);
});
