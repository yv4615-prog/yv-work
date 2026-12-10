const test = require("node:test");
const assert = require("node:assert/strict");
const {
  normalizePhone,
  safeEqualSecret,
  safeErrorMeta,
  isWebhookAuthorized
} = require("../src/utils/security");

test("normalizePhone handles Israeli international prefix and rejects invalid values", () => {
  assert.equal(normalizePhone("972501234567"), "0501234567");
  assert.equal(normalizePhone("+972-50-123-4567"), "0501234567");
  assert.equal(normalizePhone("0501234567"), "0501234567");
  assert.equal(normalizePhone("123"), "");
  assert.equal(normalizePhone(""), "");
  assert.equal(normalizePhone(null), "");
});

test("safeEqualSecret accepts only exact non-empty matches", () => {
  assert.equal(safeEqualSecret("secret-value", "secret-value"), true);
  assert.equal(safeEqualSecret("secret-value", "different"), false);
  assert.equal(safeEqualSecret("secret-value", "secret-value "), false);
  assert.equal(safeEqualSecret("", ""), false);
  assert.equal(safeEqualSecret("secret-value", undefined), false);
});

test("safeErrorMeta exposes only status and bounded error code", () => {
  const error = {
    message: "contains private request data",
    response: { status: 502, data: { phone: "0501234567", answer: "private" } },
    code: "ECONNRESET"
  };
  const meta = safeErrorMeta(error);
  assert.deepEqual(meta, { status: 502, code: "ECONNRESET" });
  assert.equal(JSON.stringify(meta).includes("0501234567"), false);
  assert.equal(JSON.stringify(meta).includes("private"), false);
  const plainErrorMeta = safeErrorMeta(new Error("no response"));
  assert.equal(plainErrorMeta.status, null);
  assert.equal(plainErrorMeta.code, null);
  assert.equal(plainErrorMeta.name, "Error");
  assert.equal(typeof plainErrorMeta.location, "string");
});


test("Supabase ban checks fail closed when service-role configuration is missing", async () => {
  const { spawnSync } = require("node:child_process");
  const script = [
    'delete process.env.SUPABASE_SERVICE_ROLE_KEY;',
    'delete process.env.SUPABASE_KEY;',
    'delete process.env.SUPABASE_URL;',
    'const db = require("./src/services/supabase");',
    'if (db.isConfigured()) process.exit(2);',
    'db.isUserBanned("0501234567").then(() => process.exit(3), (err) => {',
    '  if (!/service-role configuration is required/.test(err.message)) process.exit(4);',
    '  process.exit(0);',
    '});'
  ].join("\n");
  const result = spawnSync(process.execPath, ["-e", script], {
    cwd: require("node:path").resolve(__dirname, ".."),
    env: { ...process.env, SUPABASE_SERVICE_ROLE_KEY: "", SUPABASE_KEY: "", SUPABASE_URL: "" },
    encoding: "utf8",
    timeout: 5000
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test("webhook authentication prefers the header and can disable query-string secrets", () => {
  assert.equal(isWebhookAuthorized("secret", "secret", "wrong", true), true);
  assert.equal(isWebhookAuthorized("secret", "wrong", "secret", true), false);
  assert.equal(isWebhookAuthorized("secret", "", "secret", true), true);
  assert.equal(isWebhookAuthorized("secret", "", "secret", false), false);
  assert.equal(isWebhookAuthorized("secret", "", "", true), false);
});


test("safeErrorMeta exposes bounded error diagnostics without messages or request data", () => {
  const error = new TypeError("private phone 0501234567 and bearer secret");
  const meta = safeErrorMeta(error);
  assert.equal(meta.name, "TypeError");
  assert.equal(meta.status, null);
  assert.equal(meta.code, null);
  assert.equal(JSON.stringify(meta).includes("0501234567"), false);
  assert.equal(JSON.stringify(meta).includes("bearer secret"), false);
});
