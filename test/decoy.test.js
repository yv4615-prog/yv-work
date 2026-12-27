"use strict";

// Tests for the decoy transfer endpoint (POST /decoy/transfer).
// The handler is exercised directly with mock req/res — no HTTP server,
// no real secrets, no real numbers (fake DID/target throughout).
// Every failure case must return the exact same generic hangup, with no
// hint about which check failed, and the handler must never log.

const test = require("node:test");
const assert = require("node:assert/strict");
const { createDecoyTransferHandler } = require("../src/routes/decoy");
const { normalizePhone, safeEqualSecret } = require("../src/utils/security");

const FAKE_DID = "0733643550";
const FAKE_TARGET = "0700000000";

function makeHandler(overrides = {}) {
  return createDecoyTransferHandler({
    getSecret: () => overrides.secret ?? "test-decoy-secret-0123456789abcdef",
    getDecoyDid: () => overrides.did ?? FAKE_DID,
    getTargetSystem: () => overrides.target ?? FAKE_TARGET,
    normalizePhone,
    safeEqualSecret,
  });
}

function mockReq({ method = "POST", userAgent = "yemot-core-api/1.0", query = {}, body = {} } = {}) {
  const headers = { "user-agent": userAgent };
  return {
    method,
    query,
    body,
    get: (name) => headers[String(name).toLowerCase()] || "",
  };
}

function mockRes() {
  const res = { statusCode: 200, headers: {}, body: null };
  res.set = (k, v) => { res.headers[k] = v; return res; };
  res.send = (b) => { res.body = b; return res; };
  return res;
}

function call(handler, reqOpts) {
  const req = mockReq(reqOpts);
  const res = mockRes();
  handler(req, res);
  return res;
}

function withNoConsole(fn) {
  const calls = [];
  const orig = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  for (const key of Object.keys(orig)) console[key] = (...a) => calls.push([key, ...a]);
  try { fn(); } finally { Object.assign(console, orig); }
  return calls;
}

const GOOD_BODY = {
  ApiDID: FAKE_DID,
  ApiRealDID: FAKE_DID,
  ApiExtension: "",
  ApiPhone: "0500000001",
  secret: "test-decoy-secret-0123456789abcdef",
};

test("correct request returns routing_yemot to the target", () => {
  const res = call(makeHandler(), { body: { ...GOOD_BODY } });
  assert.equal(res.body, `routing_yemot=${FAKE_TARGET}`);
  assert.equal(res.headers["Content-Type"], "text/plain; charset=utf-8");
});

test("wrong secret returns the generic hangup", () => {
  const res = call(makeHandler(), { body: { ...GOOD_BODY, secret: "wrong-secret" } });
  assert.equal(res.body, "go_to_folder=hangup");
});

test("no secret at all returns the generic hangup", () => {
  const { secret, ...noSecret } = GOOD_BODY;
  const res = call(makeHandler(), { body: noSecret });
  assert.equal(res.body, "go_to_folder=hangup");
});

test("secret sent as a bare api_add_0 token (param name) is accepted", () => {
  const { secret, ...noSecret } = GOOD_BODY;
  const res = call(makeHandler(), {
    body: { ...noSecret, "test-decoy-secret-0123456789abcdef": "" },
  });
  assert.equal(res.body, `routing_yemot=${FAKE_TARGET}`);
});

test("secret via x-webhook-secret header is accepted", () => {
  const { secret, ...noSecret } = GOOD_BODY;
  const req = mockReq({ body: noSecret });
  const origGet = req.get;
  req.get = (name) => (String(name).toLowerCase() === "x-webhook-secret"
    ? "test-decoy-secret-0123456789abcdef" : origGet(name));
  const res = mockRes();
  makeHandler()(req, res);
  assert.equal(res.body, `routing_yemot=${FAKE_TARGET}`);
});

test("wrong ApiDID returns the generic hangup", () => {
  const res = call(makeHandler(), { body: { ...GOOD_BODY, ApiDID: "0799999999" } });
  assert.equal(res.body, "go_to_folder=hangup");
});

test("wrong ApiRealDID returns the generic hangup", () => {
  const res = call(makeHandler(), { body: { ...GOOD_BODY, ApiRealDID: "0799999999" } });
  assert.equal(res.body, "go_to_folder=hangup");
});

test("972-prefixed DID forms match the decoy", () => {
  const res = call(makeHandler(), {
    body: { ...GOOD_BODY, ApiDID: "972733643550", ApiRealDID: "972733643550" },
  });
  assert.equal(res.body, `routing_yemot=${FAKE_TARGET}`);
});

test("non-root ApiExtension returns the generic hangup", () => {
  const res = call(makeHandler(), { body: { ...GOOD_BODY, ApiExtension: "1" } });
  assert.equal(res.body, "go_to_folder=hangup");
});

test("root ApiExtension forms are accepted", () => {
  for (const ext of ["", "/", "0", "root"]) {
    const res = call(makeHandler(), { body: { ...GOOD_BODY, ApiExtension: ext } });
    assert.equal(res.body, `routing_yemot=${FAKE_TARGET}`, `ext=${JSON.stringify(ext)}`);
  }
});

test("GET (non-POST) returns the generic hangup", () => {
  const res = call(makeHandler(), { method: "GET", body: { ...GOOD_BODY } });
  assert.equal(res.body, "go_to_folder=hangup");
});

test("missing/non-Yemot User-Agent returns the generic hangup", () => {
  const res = call(makeHandler(), { userAgent: "curl/8.0", body: { ...GOOD_BODY } });
  assert.equal(res.body, "go_to_folder=hangup");
  const res2 = call(makeHandler(), { userAgent: "", body: { ...GOOD_BODY } });
  assert.equal(res2.body, "go_to_folder=hangup");
});

test("unconfigured secret or target fails closed with hangup", () => {
  const res = call(makeHandler({ secret: "" }), { body: { ...GOOD_BODY } });
  assert.equal(res.body, "go_to_folder=hangup");
  const res2 = call(makeHandler({ target: "" }), { body: { ...GOOD_BODY } });
  assert.equal(res2.body, "go_to_folder=hangup");
});

test("handler never logs, on success or failure", () => {
  const calls = withNoConsole(() => {
    call(makeHandler(), { body: { ...GOOD_BODY } });
    call(makeHandler(), { body: { ...GOOD_BODY, secret: "wrong" } });
  });
  assert.deepEqual(calls, []);
});

test("failure responses are identical regardless of which check failed", () => {
  const failures = [
    call(makeHandler(), { body: { ...GOOD_BODY, secret: "wrong" } }).body,
    call(makeHandler(), { body: { ...GOOD_BODY, ApiDID: "0799999999" } }).body,
    call(makeHandler(), { body: { ...GOOD_BODY, ApiExtension: "5" } }).body,
    call(makeHandler(), { userAgent: "curl/8.0", body: { ...GOOD_BODY } }).body,
  ];
  assert.ok(failures.every((b) => b === "go_to_folder=hangup"));
});
