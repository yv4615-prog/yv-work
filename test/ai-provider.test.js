const test = require("node:test");
const assert = require("node:assert/strict");
const { createOpenAICompatibleClient } = require("../src/services/ai/openai-compatible");

test("OpenAI-compatible client normalizes completion response", async () => {
  let captured;
  const client = createOpenAICompatibleClient({
    endpoint: "https://api.example.test/v1/chat/completions",
    apiKey: "test-key",
    post: async (...args) => {
      captured = args;
      return {
        data: {
          model: "model-v2",
          choices: [{ message: { content: "  שלום  " } }],
          usage: { total_tokens: 12 }
        }
      };
    }
  });

  const result = await client.complete({
    model: "model-v1",
    messages: [{ role: "user", content: "שלום" }],
    requestTimeoutMs: 5000
  });

  assert.deepEqual(result, {
    content: "שלום",
    model: "model-v2",
    usage: { total_tokens: 12 }
  });
  assert.equal(captured[0], "https://api.example.test/v1/chat/completions");
  assert.equal(captured[1].model, "model-v1");
  assert.equal(captured[2].headers.Authorization, "Bearer test-key");
  assert.equal(captured[2].timeout, 5000);
});

test("OpenAI-compatible client validates inputs and provider responses", async () => {
  assert.throws(() => createOpenAICompatibleClient({
    endpoint: "http://insecure.example.test",
    apiKey: "key",
    post: async () => ({})
  }), /HTTPS/);

  const client = createOpenAICompatibleClient({
    endpoint: "https://api.example.test/chat",
    apiKey: "key",
    post: async () => ({ data: { choices: [{ message: { content: " " } }] } })
  });

  await assert.rejects(
    client.complete({ model: "model", messages: [{ role: "user", content: "hi" }] }),
    /no message content/
  );
  await assert.rejects(client.complete({ model: "", messages: [] }), /model name/);
});
