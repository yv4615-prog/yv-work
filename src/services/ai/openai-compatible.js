function createOpenAICompatibleClient({ endpoint, apiKey, post, defaultHeaders = {}, timeoutMs = 12000 }) {
  if (typeof endpoint !== "string" || !endpoint.startsWith("https://")) {
    throw new TypeError("A valid HTTPS endpoint is required");
  }
  if (typeof apiKey !== "string" || !apiKey.trim()) {
    throw new TypeError("An API key is required");
  }
  if (typeof post !== "function") {
    throw new TypeError("An HTTP post function is required");
  }

  return {
    async complete({ model, messages, requestTimeoutMs = timeoutMs }) {
      if (typeof model !== "string" || !model.trim()) {
        throw new TypeError("A model name is required");
      }
      if (!Array.isArray(messages) || messages.length === 0) {
        throw new TypeError("At least one chat message is required");
      }

      const timeout = Number.isFinite(requestTimeoutMs)
        ? Math.min(Math.max(requestTimeoutMs, 1000), 60000)
        : timeoutMs;

      const response = await post(
        endpoint,
        { model, messages },
        {
          headers: {
            ...defaultHeaders,
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json"
          },
          timeout
        }
      );

      const choice = response?.data?.choices?.[0];
      const content = choice?.message?.content;
      if (typeof content !== "string" || !content.trim()) {
        throw new Error("AI provider returned no message content");
      }

      return {
        content: content.trim(),
        model: typeof response?.data?.model === "string" ? response.data.model : model,
        usage: response?.data?.usage && typeof response.data.usage === "object"
          ? response.data.usage
          : null
      };
    }
  };
}

module.exports = { createOpenAICompatibleClient };
