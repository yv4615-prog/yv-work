"use strict";

// Gemini client: generateContent (search grounding) + Interactions API
// (stateful conversation; Google keeps the history server-side and each turn
// only sends the new input plus previous_interaction_id).

function assertModel(model) {
  if (typeof model !== "string" || !/^[a-zA-Z0-9._-]+$/.test(model)) {
    throw new TypeError("A valid Gemini model name is required");
  }
}
function assertKey(apiKey) {
  if (typeof apiKey !== "string" || !apiKey.trim()) {
    throw new TypeError("A Gemini API key is required");
  }
}
function clampTimeout(timeoutMs) {
  return Number.isFinite(timeoutMs)
    ? Math.min(Math.max(timeoutMs, 1000), 60000)
    : 12000;
}

// Convert generateContent-style function declarations to Interactions tools.
function toInteractionTools(declarations) {
  const lower = (value) => {
    if (Array.isArray(value)) return value.map(lower);
    if (value && typeof value === "object") {
      const out = {};
      for (const [key, item] of Object.entries(value)) {
        out[key] = key === "type" && typeof item === "string" ? item.toLowerCase() : lower(item);
      }
      return out;
    }
    return value;
  };
  return (Array.isArray(declarations) ? declarations : []).map((tool) => ({
    type: "function",
    name: tool.name,
    description: tool.description || "",
    parameters: lower(tool.parameters || { type: "object", properties: {} })
  }));
}

// Normalize an Interactions response into {id, text, calls:[{id,name,args}]}.
function parseInteraction(data) {
  const steps = Array.isArray(data?.steps) ? data.steps
    : Array.isArray(data?.outputs) ? data.outputs : [];
  const calls = [];
  let text = typeof data?.output_text === "string" ? data.output_text : "";
  for (const step of steps) {
    if (!step || typeof step !== "object") continue;
    if (step.type === "function_call" && step.name) {
      let args = step.arguments;
      if (typeof args === "string") {
        try { args = JSON.parse(args); } catch { args = {}; }
      }
      calls.push({ id: step.id || "", name: step.name, args: args && typeof args === "object" ? args : {} });
    } else if (step.type === "model_output" || step.type === "text") {
      const content = Array.isArray(step.content) ? step.content : [];
      for (const part of content) {
        if (part?.type === "text" && typeof part.text === "string") text += part.text;
      }
      if (typeof step.text === "string") text += step.text;
    }
  }
  return { id: typeof data?.id === "string" ? data.id : null, text: text.trim(), calls };
}

function createGeminiClient({ post }) {
  if (typeof post !== "function") {
    throw new TypeError("An HTTP post function is required");
  }
  return {
    async generateContent({ model, payload, apiKey, timeoutMs = 12000 }) {
      assertModel(model);
      assertKey(apiKey);
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        throw new TypeError("A Gemini request payload is required");
      }
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
      return post(url, payload, {
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        timeout: clampTimeout(timeoutMs)
      });
    },

    // One stateful turn. previousInteractionId continues Google's stored
    // conversation; systemInstruction/tools are turn-scoped and resent.
    async createInteraction({ model, input, systemInstruction, tools, previousInteractionId, apiKey, timeoutMs = 12000 }) {
      assertModel(model);
      assertKey(apiKey);
      const payload = { model, input, store: true };
      if (systemInstruction) payload.system_instruction = systemInstruction;
      if (Array.isArray(tools) && tools.length) payload.tools = tools;
      if (previousInteractionId) payload.previous_interaction_id = previousInteractionId;
      const response = await post(
        "https://generativelanguage.googleapis.com/v1beta/interactions",
        payload,
        {
          headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
          timeout: clampTimeout(timeoutMs)
        }
      );
      return parseInteraction(response?.data);
    }
  };
}

module.exports = { createGeminiClient, parseInteraction, toInteractionTools };
