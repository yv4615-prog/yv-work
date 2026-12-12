# Production Readiness Audit

Audit date: 2026-12-07
Audited ref: `security-hardening`
Audited commit: `d272f150434d553779eeda1ba515dd55e7110d24`

## Scope and safety

- Read-only audit of the `security-hardening` branch.
- No deployment, Supabase mutation, Render mutation, or changes to `main`.
- The branch currently exists and points to the commit above.
- GitHub reports branch protection disabled for `security-hardening`; this is a repository setting and is not changed by this audit.

## Repository inventory

- Runtime: Node.js 24 (`>=24 <25`).
- Entry point: `src/server.js` (2,107 lines; approximately 96.6 KB).
- Existing modules: `src/config/index.js`, `src/services/prompts.js`, `src/services/supabase.js`.
- Runtime dependencies: Express 4, Axios, FormData, fluent-ffmpeg, @ffmpeg-installer/ffmpeg.
- Scripts: `start` only; no test/lint scripts.
- No lockfile, test directory, or GitHub Actions workflow exists in the audited tree.
- Render starts `node src/server.js`, uses `npm install`, and configures Node 24.
- Supabase schema includes conversation logs, sessions, consent, settings, memory facts, and telemetry.

## Findings

### Critical / high priority

1. **Concurrency and idempotency are process-local.** Rate limits, duplicate-call tracking, active sessions, and local bans use in-memory Map/Set objects. They reset on restart and are not shared between multiple instances. Concurrent requests for the same phone can load the same prior session and overwrite each other's updates.
2. **Webhook secret can be supplied in the query string.** This preserves compatibility but puts the credential in a URL, where URLs may be retained by provider or proxy logs. Prefer the existing `x-webhook-secret` header when Yemot supports it; retain query authentication only as a documented compatibility mode until verified.
3. **Sensitive conversation data is stored.** The Supabase schema stores caller phone numbers and question/answer text. Consent behavior and deletion/withdrawal flows must be verified end-to-end before changing retention or logging behavior.
4. **Supabase failure logging is too broad in several functions.** Some paths log `err.response.data`; responses may contain user data or request details. Replace with sanitized status/code/component metadata.
5. **yt-dlp is installed/updated at runtime and periodically.** This makes deployments less reproducible and introduces an external update operation during service lifetime. Pin a known version and make updates deliberate, with a controlled fallback strategy.

### Medium priority

6. **Large, tightly coupled entry point.** `src/server.js` still owns HTTP routing, authentication, Yemot request handling, audio, downloads, search, AI-provider calls, session logic, and operational behavior.
7. **No automated quality gate.** There is no lockfile, test script, lint script, CI workflow, or evidence of automated compatibility tests.
8. **Health endpoint exposes configuration presence.** It does not return secret values, but it is public and reports which integrations are configured. Review whether this operational detail should remain public.
9. **Rate limiting is per phone and in-memory.** It does not provide a shared global limit or protection against distributed abuse; proxy/IP behavior also needs explicit validation.
10. **Telemetry is asynchronous and best-effort.** This is appropriate for avoiding webhook latency, but failure handling, event schemas, retention, and bounded storage need review.

### Existing safeguards to preserve

- Webhook routes are authenticated before body parsing.
- Secret comparison uses `crypto.timingSafeEqual` after checking equal buffer lengths.
- Request bodies are limited to 256 KB.
- Caller phone is normalized and invalid numbers are rejected.
- API keys are read from environment variables rather than caller-supplied request parameters.
- Supabase uses a 5-second default HTTP timeout.
- Persistent sessions and consent records already exist in the schema.
- Audio recording path is constrained to the expected Yemot transcription folder pattern.
- Search results are explicitly treated as untrusted external data in the prompt.

## Compatibility constraints

- Keep the current Yemot webhook routes (`/` and `/process-audio`) and response formats until verified against real provider behavior.
- Preserve current environment variable names and Render start command during the refactor.
- Preserve WAV output expectations and the existing Yemot upload flow.
- Do not require a Supabase schema migration as part of the initial modularization.
- Do not deploy automatically.

## Recommended implementation sequence

1. **Baseline and reproducibility:** add lockfile, scripts, Node version checks, test harness, and CI. Record current Yemot response/route behavior in contract tests.
2. **Security hardening:** sanitize logs, validate configuration at startup without breaking existing deployments, review query-secret compatibility, bound in-memory structures, and test webhook auth/body limits.
3. **Safe modularization:** extract configuration, HTTP middleware/routes, Yemot adapter, audio pipeline, AI orchestration, and session orchestration behind existing interfaces. Move in small commits.
4. **Concurrency and persistence:** add per-caller request serialization/idempotency and a shared persistence-backed limiter only after designing compatibility-safe Supabase operations.
5. **AI provider layer:** normalize provider interfaces, explicit timeouts/token budgets, retry classification, model routing, and fallback rules. Keep current Gemini-first behavior as the baseline.
6. **Operations:** pinned yt-dlp release management, bounded cache/queue behavior, sanitized telemetry, and deployment/runbook documentation.

## Verification gates

- Unit tests for normalization, auth, configuration, idempotency, and provider selection.
- Integration tests with mocked Yemot, Supabase, Gemini, STT, TTS, and upload endpoints.
- Contract checks for Yemot response text, folder routing, and WAV format.
- CI must pass before each implementation commit is considered complete.
- Render deployment remains a separate manual approval step.
