#!/usr/bin/env python3
"""Live simulation of the 8/4 subscriber menu + billing webhook on chaim-roni.
Secrets and phone numbers stay in memory only; output shows last-4 digits
and dates, never full numbers or secrets.
"""
import json, os, sys, urllib.parse, urllib.request

sys.path.insert(0, os.path.expanduser("~/workspace/custom-connectors/custom.yemot-hamashiach/bin"))
import yemot
from dynamic_credentials import add_surrogate_to_request

BASE = "http://152.70.5.57:10000"
TEST = "0500000001"  # test number, deleted at the end

def ext1_link():
    ini, _ = yemot.ext_files("1", raw=True)
    return ini["api_link"]

def secret_from(link):
    return dict(urllib.parse.parse_qsl(urllib.parse.urlparse(link).query))["secret"]

def admin_phone():
    url = f"{yemot.BASE}/DownloadFile?path={urllib.parse.quote('ivr2:8/WhiteList.ini')}"
    req = urllib.request.Request(url, headers={"Accept": "*/*"})
    add_surrogate_to_request(req, "custom.yemot-hamashiach", allowed_hosts=yemot.ALLOWED_HOSTS)
    with urllib.request.build_opener(yemot.NoRedirect()).open(req, timeout=30) as r:
        lines = [ln.strip() for ln in r.read().decode().splitlines() if ln.strip()]
    assert len(lines) == 1, f"expected 1 whitelist entry, got {len(lines)}"
    return lines[0]

def call(path, params=None, method="GET", body=None):
    url = BASE + path
    if params:
        url += "?" + urllib.parse.urlencode(params)
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, method=method, data=data,
                                 headers={"Content-Type": "application/json"} if data else {})
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return r.status, r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace")

def check(step, cond, detail=""):
    print(("PASS " if cond else "FAIL ") + step + (f" :: {detail}" if detail else ""))
    if not cond:
        raise SystemExit(1)

def main():
    secret = secret_from(ext1_link())
    admin = admin_phone()
    # 0. no secret -> 403 ; non-admin -> hangup
    st, _ = call("/subs-admin", {"ApiPhone": admin})
    check("subs-admin without secret is 403", st == 403, f"HTTP {st}")
    st, body = call("/subs-admin", {"secret": secret, "ApiPhone": "0521111111"})
    check("non-admin caller is hung up", st == 200 and "go_to_folder=hangup" in body)
    # 1. menu
    st, body = call("/subs-admin", {"secret": secret, "ApiPhone": admin})
    check("admin entry shows menu with keys 1.2.3.4.0", st == 200 and "1.2.3.4.0" in body and "subsKey1" in body, body[:80])
    # 2. add flow: menu 1 -> phone -> confirm 1
    st, body = call("/subs-admin", {"secret": secret, "ApiPhone": admin, "subsKey1": "1"})
    check("add asks for phone (subsPhone1)", "subsPhone1" in body)
    st, body = call("/subs-admin", {"secret": secret, "ApiPhone": admin, "subsKey1": "1", "subsPhone1": TEST})
    check("add confirms digit by digit", "subsConfirm1" in body and "0 5 0 0 0 0 0 0 0 1" in body)
    st, body = call("/subs-admin", {"secret": secret, "ApiPhone": admin, "subsKey1": "1", "subsPhone1": TEST, "subsConfirm1": "1"})
    check("add succeeds for one month", "נוסף כמנוי פעיל לחודש" in body, body[:160])
    st, body = call("/admin/subscribers/check", {"secret": secret, "phone": TEST})
    row = json.loads(body).get("subscriber") or {}
    check("check: subscribed, one-month expiry", json.loads(body).get("subscribed") is True and row.get("expiresAt", "").startswith("2027-01-2"), f"expiresAt={row.get('expiresAt')} payment={row.get('paymentStatus')}")
    # 3. renew via menu key 4
    st, body = call("/subs-admin", {"secret": secret, "ApiPhone": admin, "subsKey1": "4", "subsPhone1": TEST, "subsConfirm1": "1"})
    check("renew succeeds for another month", "חודש לחודש נוסף" in body, body[:160])
    st, body = call("/admin/subscribers/check", {"secret": secret, "phone": TEST})
    row = json.loads(body).get("subscriber") or {}
    check("check after renew: expiry moved to Feb", row.get("expiresAt", "").startswith("2027-02-2"), f"expiresAt={row.get('expiresAt')}")
    # 4. payment failure via billing webhook -> lapsed at once
    st, body = call("/billing/webhook", {"secret": secret}, method="POST", body={"event": "payment_failed", "phone": TEST})
    check("billing webhook payment_failed accepted", st == 200, f"HTTP {st} {body[:100]}")
    st, body = call("/admin/subscribers/check", {"secret": secret, "phone": TEST})
    data = json.loads(body)
    check("check after failed charge: NOT subscribed", data.get("subscribed") is False, f"subscribed={data.get('subscribed')} reason={(data.get('subscriber') or {}).get('expiredReason')}")
    # renew must now be refused
    st, body = call("/subs-admin", {"secret": secret, "ApiPhone": admin, "subsKey1": "4", "subsPhone1": TEST, "subsConfirm1": "1"})
    check("renew refused while payment failed", "התשלום נכשל או בוטל" in body, body[:120])
    # 5. payment success -> live again, month extended
    st, body = call("/billing/webhook", {"secret": secret}, method="POST", body={"event": "payment_succeeded", "phone": TEST})
    check("billing webhook payment_succeeded accepted", st == 200)
    st, body = call("/admin/subscribers/check", {"secret": secret, "phone": TEST})
    data = json.loads(body)
    check("check after successful charge: subscribed again", data.get("subscribed") is True, f"expiresAt={(data.get('subscriber') or {}).get('expiresAt')}")
    # 6. status via menu key 3 speaks the expiry date
    st, body = call("/subs-admin", {"secret": secret, "ApiPhone": admin, "subsKey1": "3", "subsPhone1": TEST, "subsConfirm1": "1"})
    check("status speaks active + expiry date", "מנוי פעיל" in body and "במרץ 2027" in body, body[:160])
    # 7. cleanup: remove test subscriber
    st, body = call("/admin/subscribers", {"secret": secret, "phone": TEST}, method="DELETE")
    check("test subscriber removed", st == 200, f"HTTP {st}")
    st, body = call("/admin/subscribers/check", {"secret": secret, "phone": TEST})
    check("check after removal: not subscribed", json.loads(body).get("subscribed") is False)
    print("ALL LIVE SIMULATION CHECKS PASSED (test number deleted)")

if __name__ == "__main__":
    main()
