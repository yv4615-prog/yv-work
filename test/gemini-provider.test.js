const test = require("node:test");
const assert = require("node:assert/strict");
const { createGeminiClient } = require("../src/services/ai/gemini");

test("Gemini adapter builds a model-specific request with key header and timeout", async () => {
  let captured;
  const client = createGeminiClient({
    post: async (...args) => {
      captured = args;
      return { data: { candidates: [{ content: { parts: [{ text: "שלום" }] } }] } };
    }
  });

  const response = await client.generateContent({
    model: "gemini-3.5-flash",
    apiKey: "gemini-test-key",
    payload: { contents: [{ role: "user", parts: [{ text: "שלום" }] }] },
    timeoutMs: 7000
  });

  assert.equal(response.data.candidates[0].content.parts[0].text, "שלום");
  assert.match(captured[0], /models\/gemini-3\.5-flash:generateContent$/);
  assert.equal(captured[2].headers["x-goog-api-key"], "gemini-test-key");
  assert.equal(captured[2].timeout, 7000);
});

test("Gemini adapter rejects invalid model names and missing credentials", async () => {
  const client = createGeminiClient({ post: async () => ({ data: {} }) });
  await assert.rejects(
    client.generateContent({ model: "../other", apiKey: "key", payload: {} }),
    /model name/
  );
  await assert.rejects(
    client.generateContent({ model: "gemini-flash", apiKey: "", payload: {} }),
    /API key/
  );
});
