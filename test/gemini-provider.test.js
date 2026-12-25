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

const { parseInteraction, toInteractionTools } = require("../src/services/ai/gemini");

test("Interactions turn sends only new input with previous id, system and tools", async () => {
  let captured;
  const client = createGeminiClient({
    post: async (...args) => {
      captured = args;
      return { data: { id: "int_2", steps: [{ type: "model_output", content: [{ type: "text", text: "בסדר" }] }] } };
    }
  });
  const tools = toInteractionTools([{
    name: "list_user_tasks", description: "List tasks",
    parameters: { type: "OBJECT", properties: { q: { type: "STRING" } }, required: [] }
  }]);
  const result = await client.createInteraction({
    model: "gemini-3.5-flash-lite", input: "ומה המשימות שלי",
    systemInstruction: "אתה רוני", tools, previousInteractionId: "int_1",
    apiKey: "key", timeoutMs: 9000
  });
  assert.equal(result.id, "int_2");
  assert.equal(result.text, "בסדר");
  assert.match(captured[0], /\/v1beta\/interactions$/);
  assert.equal(captured[1].previous_interaction_id, "int_1");
  assert.equal(captured[1].input, "ומה המשימות שלי");
  assert.equal(captured[1].system_instruction, "אתה רוני");
  assert.deepEqual(captured[1].tools[0], {
    type: "function", name: "list_user_tasks", description: "List tasks",
    parameters: { type: "object", properties: { q: { type: "string" } }, required: [] }
  });
});

test("parseInteraction extracts function calls and legacy output_text", () => {
  const parsed = parseInteraction({
    id: "int_3",
    steps: [
      { type: "function_call", id: "call_1", name: "create_user_task", arguments: "{\"title\":\"x\"}" },
      { type: "model_output", content: [{ type: "text", text: "נוצר" }] }
    ]
  });
  assert.deepEqual(parsed.calls, [{ id: "call_1", name: "create_user_task", args: { title: "x" } }]);
  assert.equal(parsed.text, "נוצר");
  assert.equal(parseInteraction({ id: "i", output_text: "שלום" }).text, "שלום");
});
