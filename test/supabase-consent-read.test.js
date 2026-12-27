const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");

test("getConsent distinguishes a database outage from missing consent", () => {
  const script = `
    const http = require("node:http");
    const server = http.createServer((_req, res) => {
      res.writeHead(503, { "content-type": "application/json" });
      res.end(JSON.stringify({ message: "temporarily unavailable" }));
    });
    server.listen(0, "127.0.0.1", async () => {
      process.env.SUPABASE_URL = "http://127.0.0.1:" + server.address().port;
      process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
      const db = require("./src/services/supabase");
      try {
        await db.getConsent("0501234567");
        server.close(() => process.exit(2));
      } catch (error) {
        const ok = /Unable to verify caller consent status/.test(error.message);
        server.close(() => process.exit(ok ? 0 : 3));
      }
    });
  `;
  const result = spawnSync(process.execPath, ["-e", script], {
    cwd: path.resolve(__dirname, ".."),
    encoding: "utf8",
    timeout: 8000
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});


test("structured memory reads exclude semantic embeddings so project facts keep their own query budget", () => {
  const script = `
    const http = require("node:http");
    let category = null;
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, "http://127.0.0.1");
      category = url.searchParams.get("and") || url.searchParams.get("category");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify([{ category: "projects", fact_key: "crm", content: "{}" }]));
    });
    server.listen(0, "127.0.0.1", async () => {
      process.env.SUPABASE_URL = "http://127.0.0.1:" + server.address().port;
      process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
      const db = require("./src/services/supabase");
      try {
        const result = await db.getMemoryFactsDetailed("0501234567", 20);
        const ok = result.status === "ok" && category === "(category.neq.semantic_memory,category.neq.trial_usage)" &&
          result.rows.length === 1 && result.rows[0].category === "projects";
        server.close(() => process.exit(ok ? 0 : 4));
      } catch (_) {
        server.close(() => process.exit(5));
      }
    });
  `;
  const result = spawnSync(process.execPath, ["-e", script], {
    cwd: path.resolve(__dirname, ".."),
    encoding: "utf8",
    timeout: 8000
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});
