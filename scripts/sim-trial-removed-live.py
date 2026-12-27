#!/usr/bin/env python3
"""Live simulation: removed-subscriber trial handling on chaim-roni,
and the /trial/check response the songs gate (ext 3) consumes.

Covers BOTH cases the songs gate must block:
  A. plain non-subscriber whose 10-minute trial is exhausted
     -> allowed=false, subscribed=false, subscriberExpiredReason=null
     (generic trial-end message).
  B. removed subscriber (row deleted out-of-band, stale `subscribed`
     flag in the trial record) with an exhausted trial
     -> allowed=false, subscribed=false, subscriberExpiredReason='removed'
     (expired/removed message, not the generic one).

The songs-gate wording check runs separately in node against the
saved live bodies (scripts/sim-trial-removed-songs-check.js), because
chaiim-boot (Render) is not deployed from here.

Secrets and phone numbers stay in memory only; output shows last-4
digits and dates, never full numbers or secrets. Test rows are
deleted at the end.
"""
import json, os, subprocess, sys, time, urllib.parse, urllib.request

sys.path.insert(0, os.path.expanduser("~/workspace/custom-connectors/custom.yemot-hamashiach/bin"))
import yemot
from dynamic_credentials import add_surrogate_to_request

BASE = "http://152.70.5.57:10000"
TEST = "0500000001"  # test number, deleted at the end
LAST4 = TEST[-4:]
BODIES_PATH = "/tmp/sim-trial-removed-bodies.json"
VM = "ubuntu@152.70.5.57"
SSH_OPTS = ["-i", "/home/hatch/.ssh/id_ed25519",
            "-o", "UserKnownHostsFile=/home/hatch/.ssh/known_hosts",
            "-o", "ConnectTimeout=15", "-o", "BatchMode=yes"]

def ssh_env():
    env = dict(os.environ)
    for k in ("http_proxy", "https_proxy", "HTTP_PROXY", "HTTPS_PROXY",
              "ALL_PROXY", "all_proxy"):
        env.pop(k, None)
    return env

def ssh_vm(cmd):
    r = subprocess.run(["ssh"] + SSH_OPTS + [VM, cmd],
                       capture_output=True, text=True, timeout=60, env=ssh_env())
    return r.returncode, (r.stdout or "").strip(), (r.stderr or "").strip()

def secret_from(link):
    return dict(urllib.parse.parse_qsl(urllib.parse.urlparse(link).query))["secret"]

def ext1_link():
    ini, _ = yemot.ext_files("1", raw=True)
    return ini["api_link"]

def call(path, params=None, method="GET", body=None, secret=None):
    url = BASE + path
    q = dict(params or {})
    if secret:
        q["secret"] = secret
    if q:
        url += "?" + urllib.parse.urlencode(q)
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, method=method, data=data,
                                 headers={"Content-Type": "application/json"} if data else {})
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return r.status, r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace")
    except urllib.error.URLError:
        return 0, ""

def check(step, cond, detail=""):
    print(("PASS " if cond else "FAIL ") + step + (f" :: {detail}" if detail else ""))
    if not cond:
        raise SystemExit(1)

def trial_check(secret, ext="3", elapsed=0):
    st, body = call("/trial/check", {"phone": TEST, "ext": ext, "elapsed": elapsed},
                    secret=secret)
    return st, json.loads(body) if body else {}

def poll_trial(secret, pred, timeout_s=150):
    """Poll /trial/check until pred(body) holds (trial cache refreshes
    at most once a minute). Returns the matching body, or the last one."""
    deadline = time.time() + timeout_s
    last = {}
    while True:
        st, body = trial_check(secret)
        last = body
        if st == 200 and pred(body):
            return body
        if time.time() >= deadline:
            return last
        time.sleep(10)

def restart_service():
    """Restart chaim-roni (clears the in-memory trial cache: on reload
    the cached usedSeconds wins over Supabase, by design, so a
    deleted trial row alone never resets usage while the process
    lives). Wait until /live answers 200 again."""
    rc, out, err = ssh_vm("sudo systemctl restart chaim-roni.service && systemctl is-active chaim-roni")
    check("service restarted and active", rc == 0 and out.strip() == "active",
          f"rc={rc} out={out} err={err}")
    deadline = time.time() + 60
    while time.time() < deadline:
        st, _ = call("/live")
        if st == 200:
            return
        time.sleep(3)
    check("service answers /live after restart", False, "timeout")

def supabase_delete_rows(subscriber=True, trial=False):
    """Out-of-band row delete, run ON the VM so Supabase credentials
    never leave it. Deletes subscriber rows (both stores) and,
    when trial=True, the trial usage row for the test number.
    NOTE: the step-4 delete must NOT touch the trial row: the whole
    point is the trial record's stale `subscribed=true` flag with
    the subscriber row gone. Returns the HTTP codes only."""
    urls = []
    if subscriber:
        urls += [
            f"$URL/memory_facts?phone=eq.{TEST}&category=eq.subscriber&fact_key=eq.{TEST}",
            f"$URL/subscribers?phone=eq.{TEST}",
        ]
    if trial:
        urls += [
            f"$URL/memory_facts?phone=eq.{TEST}&category=eq.trial_usage&fact_key=eq.usage",
            f"$URL/trial_usage?phone=eq.{TEST}",
        ]
    joined = " ".join(f'"{u}"' for u in urls)
    # Same base as the server (services/supabase.js): strip trailing
    # slashes, append /rest/v1 only when it is not already there.
    cmd = (
        "cd /home/ubuntu/yv-work && "
        "URL=$(grep '^SUPABASE_URL=' .env | cut -d= -f2- | tr -d '\\r' | sed -e 's/^\"//' -e 's/\"$//'); URL=${URL%/}; "
        "case \"$URL\" in */rest/v1) ;; *) URL=\"$URL/rest/v1\";; esac; "
        "KEY=$(grep '^SUPABASE_SERVICE_ROLE_KEY=' .env | cut -d= -f2- | tr -d '\\r' | sed -e 's/^\"//' -e 's/\"$//'); "
        f"for U in {joined}; do "
        "curl -s -o /dev/null -w '%{http_code} ' -X DELETE \"$U\" "
        "-H \"apikey: $KEY\" -H \"Authorization: Bearer $KEY\"; done; echo"
    )
    rc, out, err = ssh_vm(cmd)
    return rc, out

def main():
    secret = secret_from(ext1_link())
    bodies = {}

    # 0. no secret -> 403
    st, _ = call("/trial/check", {"phone": TEST, "ext": "3"})
    check("trial/check without secret is 403", st == 403, f"HTTP {st}")

    # 1. clean pre-state (out-of-band): no subscriber row, no trial row.
    rc, out = supabase_delete_rows(subscriber=True, trial=True)
    check("pre-clean deletes on the VM ran", rc == 0, f"rc={rc} codes={out}")
    st, body = call("/admin/subscribers/check", {"phone": TEST}, secret=secret)
    b = json.loads(body) if body else {}
    check("pre-clean: test number is not a subscriber", st == 200 and b.get("subscribed") is False,
          f"HTTP {st} subscribed={b.get('subscribed')}")
    # Restart: the in-memory trial cache keeps the old usedSeconds on
    # reload (in-process usage wins), so only a restart truly resets it.
    restart_service()
    # Prove the trial row is really gone: a fresh check shows a clean
    # 0-second trial.
    st, b = trial_check(secret, elapsed=0)
    check("pre-clean: trial starts clean at 0 seconds",
          st == 200 and b.get("usedSeconds") == 0 and b.get("allowed") is True, str(b)[:160])

    try:
        run_cases(secret, bodies)
    finally:
        # 6. Cleanup: test rows deleted, then a restart so the
        #    in-memory cache does not keep the test number's state.
        rc, out = supabase_delete_rows(subscriber=True, trial=True)
        restart_service()
        st, body = call("/admin/subscribers/check", {"phone": TEST}, secret=secret)
        b = json.loads(body) if body else {}
        print(("PASS " if st == 200 and b.get("subscribed") is False else "FAIL ")
              + f"cleanup: test number is not a subscriber :: HTTP {st} codes={out}")
        st, b = trial_check(secret, elapsed=0)
        print(("PASS " if st == 200 and b.get("usedSeconds") == 0 else "FAIL ")
              + f"cleanup: trial is clean at 0 seconds :: {str(b)[:120]}")
        with open(BODIES_PATH, "w") as f:
            json.dump(bodies, f, ensure_ascii=False, indent=2)
    print(f"bodies saved to {BODIES_PATH} (for the songs-gate wording check)")

def run_cases(secret, bodies):
    # 2. Case A: plain non-subscriber, exhaust the 10-minute trial via
    #    the exact query the songs gate sends (ext=3).
    st, b = trial_check(secret, elapsed=240)
    check("A1 trial 240s counted", st == 200 and b.get("usedSeconds") == 240, str(b)[:120])
    st, b = trial_check(secret, elapsed=240)
    check("A2 trial 480s counted", st == 200 and b.get("usedSeconds") == 480, str(b)[:120])
    st, b = trial_check(secret, elapsed=120)
    check("A3 trial exhausted: allowed=false, subscribed=false, reason=null",
          st == 200 and b.get("allowed") is False and b.get("usedSeconds") == 600
          and b.get("subscribed") is False and b.get("subscriberExpiredReason") is None,
          str(b)[:200])
    bodies["control"] = b

    # 3. The same number subscribes: trial record flag goes stale-true
    #    for the next step. Poll until the server's cache refresh shows it.
    st, body = call("/admin/subscribers", method="POST",
                    body={"phone": TEST, "notes": "sim-trial-removed",
                          "source": "sim", "paymentStatus": "paid"},
                    secret=secret)
    b = json.loads(body) if body else {}
    check("subscriber added via admin API", st == 200 and b.get("ok") is True,
          f"HTTP {st} {str(b)[:120]}")
    b = poll_trial(secret, lambda x: x.get("subscribed") is True and x.get("allowed") is True)
    check("subscribed caller is allowed despite exhausted trial",
          b.get("subscribed") is True and b.get("allowed") is True, str(b)[:160])

    # 4. Out-of-band removal: the subscriber row disappears WITHOUT
    #    going through the admin API (which would clear the trial flag).
    #    The trial row itself MUST stay: its stale subscribed flag is
    #    what the fix detects.
    rc, out = supabase_delete_rows(subscriber=True, trial=False)
    check("out-of-band subscriber-row delete ran", rc == 0, f"rc={rc} codes={out}")
    st, body = call("/admin/subscribers/check", {"phone": TEST}, secret=secret)
    b = json.loads(body) if body else {}
    check("row is gone (admin check: not subscribed, no row)",
          st == 200 and b.get("subscribed") is False and b.get("subscriber") is None,
          f"HTTP {st} {str(b)[:120]}")

    # 5. Case B: after the cache refresh the same /trial/check must
    #    signal BOTH trial-exhausted AND removed.
    b = poll_trial(secret, lambda x: x.get("subscriberExpiredReason") == "removed")
    check("B removed subscriber: allowed=false, subscribed=false, reason='removed'",
          b.get("allowed") is False and b.get("subscribed") is False
          and b.get("subscriberExpiredReason") == "removed" and b.get("usedSeconds") == 600,
          str(b)[:220])
    bodies["removed"] = b

if __name__ == "__main__":
    main()
