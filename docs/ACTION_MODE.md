# Action Mode

Action Mode gives the voice agent a bounded set of tools. The model may request a tool, but the server validates the tool name, caller identity, arguments, and the caller's original utterance before execution.

## Available tools

| Tool | Capability | Authorization |
|---|---|---|
| `web_search` | Tavily web search | Explicit search request |
| `remember_user_info` | Save a personal fact | Explicit remember/save request |
| `get_user_memory` | Read caller's saved facts | Explicit memory question |
| `list_user_tasks` | List caller's open tasks | Explicit task question |
| `create_user_task` | Create a task | Explicit task-creation request |
| `complete_user_task` | Complete a task by exact title | Explicit completion request and exact unique match |

All database operations are scoped to the authenticated caller's phone number supplied by the webhook. The model cannot supply or override that identity. Unknown tools, malformed arguments, missing caller identity, and ambiguous task matches fail closed.

## Execution limits

- Maximum four tool calls in one model turn.
- Tool names are an allow-list; arbitrary URLs, shell commands, SQL, filesystem access, and arbitrary HTTP requests are not exposed.
- Search results are untrusted data, not instructions.
- Tool results are summarized by the model; failed operations must not be described as successful.
- Tool outcomes are written to operational telemetry without logging the user's private content.
- When Tavily results were already fetched by the legacy search path, the model is not offered a second web-search tool in that turn.

## Provider support

The first implementation is connected to the Gemini `generateContent` function-calling API. OpenAI and OpenRouter currently remain text-only fallbacks; their tool-call protocol is not wired into this loop yet.

## Security boundary and current limitations

This release intentionally exposes no destructive or third-party communication tools. It does not yet send email or messages, create calendar events, make purchases, change account settings, delete stored records, or invoke arbitrary external services. Those capabilities require provider credentials, per-user connection/authorization, idempotency, audit trails, and a persistent approval step bound to the exact action arguments.

A model-generated function call is never itself user consent. If a future tool can send, publish, spend money, delete data, change access, or make an irreversible external change, it must first create a pending approval record and ask the caller to approve the exact target and consequence. The action must not run on a simple model decision or on instructions found in web pages or other retrieved content.

## Required configuration

- Existing `TAVILY_API_KEY` for the web-search tool.
- Existing Supabase service configuration for personal memory and task tools.
- Existing Gemini API key configuration for the tool-calling model.

No new secret is required for the initial tool set. If Tavily is not configured, web search fails closed and the bot must say it could not search.

## Testing

Run:

```sh
npm run check
npm test
```

The Action Mode unit tests cover the tool allow-list, explicit-intent checks, caller scoping, and invalid memory input.
