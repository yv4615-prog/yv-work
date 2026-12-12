const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");

test("missing Supabase configuration never reports consent or conversation writes as saved", () => {
  const script = `
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    const db = require("./src/services/supabase");
    (async () => {
      if (db.isConfigured()) process.exit(2);
      if (await db.setConsent("0501234567", "accepted")) process.exit(3);
      if (await db.logConversation("0501234567", "q", "a", "test")) process.exit(4);
      try {
        await db.getConsent("0501234567");
        process.exit(5);
      } catch (error) {
        if (!/Supabase is not configured/.test(error.message)) process.exit(6);
        process.exit(0);
      }
    })().catch(() => process.exit(7));
  `;
  const result = spawnSync(process.execPath, ["-e", script], {
    cwd: path.resolve(__dirname, ".."),
    encoding: "utf8",
    timeout: 8000
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});
