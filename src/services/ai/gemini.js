function createGeminiClient({ post }) {
  if (typeof post !== "function") {
    throw new TypeError("An HTTP post function is required");
  }

  return {
    async generateContent({ model, payload, apiKey, timeoutMs = 12000 }) {
      if (typeof model !== "string" || !/^[a-zA-Z0-9._-]+$/.test(model)) {
        throw new TypeError("A valid Gemini model name is required");
      }
      if (typeof apiKey !== "string" || !apiKey.trim()) {
        throw new TypeError("A Gemini API key is required");
      }
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        throw new TypeError("A Gemini request payload is required");
      }

      const timeout = Number.isFinite(timeoutMs)
        ? Math.min(Math.max(timeoutMs, 1000), 60000)
        : 12000;
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

      return post(url, payload, {
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey
        },
        timeout
      });
    }
  };
}

module.exports = { createGeminiClient };
