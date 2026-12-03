# Cloudflare Telegram Runtime

AIFriend's event-driven runtime is hosted on Cloudflare.

## Current release status

- Production Worker `aifriend-runtime` is active at version **#14** (2026-12-03).
- The user confirmed that the channel-comment routing fix works: direct channel updates are context-only, while the automatic forward in the linked discussion group receives Layla's reply.
- GitHub `dev` branch `cloudflare/worker.js` contains a separate development implementation and is not identical to production v14.
- The integrated development branch contains D1 RAG, isolated per-user memory, response-style guardrails, strict secret redaction and expanded Telegram update handling. These changes are not deployed; production remains on Worker v14. GitHub Actions remains the CI and manual-administration plane; Telegram message delivery is handled by the Worker.

## Deployed resources

- Worker: \`aifriend-runtime\`
- Endpoint: \`https://aifriend-runtime.vanya-kuzyk1.workers.dev\`
- Health: \`GET /health\`
- Telegram webhook: \`POST /telegram/webhook\`
- Queue: \`aifriend-events\` (EU)
- Dead-letter queue: \`aifriend-dead-letter\` (EU)
- D1 database: \`aifriend-state\`, UUID \`93879f9b-9ab6-4427-a929-2129addc1471\`, jurisdiction \`eu\`
- Durable Object class: \`ChatActor\`, one instance per Telegram chat

D1 is explicitly created with EU jurisdiction. This controls D1 data residency only; Telegram and Groq remain separate external processors.

## Required Worker secrets

Open Cloudflare Dashboard → Workers & Pages → \`aifriend-runtime\` → Settings → Variables and Secrets. Add these as **Secrets**, not plaintext Variables:

- \`TELEGRAM_BOT_TOKEN\`: token from BotFather.
- \`GROQ_API_KEY\`: Groq API key.
- \`TELEGRAM_WEBHOOK_SECRET\`: a generated secret used to authenticate Telegram webhook requests.
- \`ADMIN_SETUP_TOKEN\`: is not currently configured. It is a temporary bootstrap secret only if webhook re-registration is deliberately required; remove it immediately after that operation.

Do not put any of these values in GitHub files, Issues, workflow inputs, commits, chat messages, or logs.

Optional non-secret Variables:

- GROQ_MODEL: defaults to openai/gpt-oss-120b. If 120B fails after retries, the Worker automatically falls back to openai/gpt-oss-20b.
- GROQ_COMPOUND_MODEL: defaults to groq/compound-mini for explicit searches and tool-assisted calculations.
- GROQ_DEEP_RESEARCH_MODEL: defaults to groq/compound for requests that need multiple searches or tool calls.
- GROQ_VISION_MODEL: defaults to qwen/qwen3.8-27b; used only when an image is actually attached.
- GROQ_STT_MODEL: defaults to whisper-large-v3-turbo for multilingual transcription.
- GROQ_STT_TRANSLATION_MODEL: defaults to whisper-large-v3 and is used only when an audio caption contains /translate or asks to translate into English.
- \`GROQ_TTS_ENABLED\`: defaults to enabled.
- GROQ_TTS_ENGLISH_MODEL / GROQ_TTS_ENGLISH_VOICE: optional English Orpheus settings. Default voice: female autumn.
- GROQ_TTS_ARABIC_MODEL / GROQ_TTS_ARABIC_VOICE: optional Saudi Arabic Orpheus settings. Default voice: female lulwa.
- Legacy GROQ_TTS_MODEL / GROQ_TTS_VOICE are accepted only when they match the selected language.

Cloudflare creates a new Worker version when a Secret is changed. The required bindings and Durable Object migration are already provisioned.

## Register Telegram webhook

The production webhook is already registered and active. Do not run these commands during routine deployments. For deliberate webhook recovery only, temporarily add ADMIN_SETUP_TOKEN, perform the operation, verify it, and remove the temporary secret.

\`\`\`sh
curl -X POST "https://aifriend-runtime.vanya-kuzyk1.workers.dev/admin/register-webhook" \\
  -H "Authorization: Bearer <ADMIN_SETUP_TOKEN>" \\
  -H "Content-Type: application/json" \\
  --data '{}'
\`\`\`

Check Telegram's webhook registration without revealing the bot token:

\`\`\`sh
curl "https://aifriend-runtime.vanya-kuzyk1.workers.dev/admin/webhook-status" \\
  -H "Authorization: Bearer <ADMIN_SETUP_TOKEN>"
\`\`\`

The status response returns whether a URL is configured, pending update count, and any recent Telegram delivery error. It never returns the webhook URL or credentials.

After any deliberate webhook recovery, delete \`ADMIN_SETUP_TOKEN\` from Worker Secrets. Keep \`TELEGRAM_WEBHOOK_SECRET\`, \`TELEGRAM_BOT_TOKEN\`, and \`GROQ_API_KEY\`.

## Runtime behavior

The file `cloudflare/worker.js` on branch `dev` is the integrated development implementation and is not identical to production Worker version #14. Before deploying it, run the full test suite, review D1 migrations, preserve existing bindings, deploy the exact tested source and verify the resulting Worker version. Do not overwrite the live runtime.

- Webhook validates Telegram's \`X-Telegram-Bot-Api-Secret-Token\` header before queuing data.
- Direct `channel_post` and `edited_channel_post` updates are context-only. The automatic forward into the linked discussion group is processed as the post's root; Layla replies to that root inside the discussion group, so Telegram renders the answer as a comment rather than a standalone channel post.
- Production v14 uses D1 for inbox/outbox delivery state, messages, thread_links and long_term_memory. It supplies up to 12 recent messages plus lexically selected memory facts. The user_memory and conversation_summaries tables exist, but the v14 Worker does not yet use the newer per-user profile and RAG pipeline. The Queue buffers work; a Durable Object serializes processing per chat.
- Routine text uses openai/gpt-oss-120b and automatically falls back to openai/gpt-oss-20b after primary-model retries. Production v14 uses the normal text route for legacy memory consolidation. The development per-user memory pipeline uses 20B directly to control cost. Images use qwen/qwen3.8-27b; voice messages are transcribed with whisper-large-v3-turbo.
- Groq Speech-to-Text uses whisper-large-v3-turbo for normal voice messages. Add the caption /translate or “Переведи на английский” to use the audio/translations endpoint with whisper-large-v3; this translation endpoint returns English text and is intentionally not called for ordinary voice messages.
- Groq Orpheus TTS supports English and Saudi Arabic only and accepts up to 200 characters. It returns WAV; the Worker sends it as a clearly labelled audio document. Russian voice messages are transcribed, but responses remain text because Orpheus does not support Russian.
- Videos are identified and stored as context metadata but the first Cloudflare runtime does not extract video frames. Layla must not claim to have watched a video.
- DEV ONLY, not deployed: one Layla identity spans all chats. Per-user memory is keyed by Telegram user ID and consolidates after 20 new messages from that account across chats. The same user's profile follows them between private conversations; private user profiles are not injected into group replies.
- DEV ONLY, not deployed: RAG v1 retrieves up to 20 older messages from the same chat, thread and Telegram sender, joins the original Layla reply, ranks candidates locally and injects at most three relevant snippets. Retrieval uses D1 only: no embeddings, Vectorize, Workers AI or extra Groq call.
- DEV ONLY, not deployed: cross-user memory retrieval is disabled. Another participant's private profile is never loaded into the current user's prompt. Shared global memory is not used by automatic replies.
- DEV ONLY, not deployed: each chat or discussion thread has its own rolling Summary. After 45 new context rows, the oldest 20 are summarized into a cumulative Summary (up to 4000 characters), while the latest 25 messages remain verbatim in the model prompt. Original messages remain in D1. A 500-message local buffer is used by the GitHub Actions fallback path.
- DEV ONLY, not deployed: strict secrets (passwords, API keys, tokens, cookies, OTPs, private keys, seed/recovery phrases and payment data) are redacted before text updates are queued or archived, and are excluded from memory and summaries. Voice audio still passes to STT before the resulting transcript is redacted.
- DEV ONLY, not deployed: up to eight relevant facts from the current user's private profile and three relevant same-sender history snippets may be injected. Explicit clear-memory requests delete the current owner's private profile and current thread Summary without another Groq call.
- DEV ONLY, not deployed: ordinary replies use a smaller dynamic token budget, while explicit research/calculation requests retain a larger budget. Exact one-word channel test posts are ignored before a Groq request.
- DEV ONLY, not deployed: Layla's style prompt favors short replies to short messages, limits stacked metaphors and repeated rhetorical questions, and requires feminine grammatical self-reference.
- Uncertain Telegram send results are marked \`delivery_unknown\` and are not blindly retried.
- Queue consumer retries failed dispatches and sends exhausted messages to \`aifriend-dead-letter\`.


## Development Telegram update coverage

The integrated development Worker subscribes to the supported update types in TELEGRAM_ALLOWED_UPDATES, including channel posts and edits, ordinary and Business messages, guest messages, reactions, callback and inline queries, widget queries, membership and join-request changes, boosts, polls, payment updates, subscriptions, and bot-management events.

- Direct `channel_post` and `edited_channel_post` updates are stored as context-only and never trigger a standalone bot post in the broadcast channel.
- The automatic forward of a new channel post into its linked discussion group becomes the processing root. Layla replies to that forwarded root message, which makes Telegram display the response as a comment under the original publication.
- Production Worker `aifriend-runtime` is active at version #14 (2026-12-03). The user confirmed that its channel-comment routing fix works. The development source in `cloudflare/worker.js` is not deployed; secrets and bindings remain managed in Cloudflare and are never committed.
- Edited messages and posts update the existing context record instead of creating a second copy.
- Ordinary group messages are processed even without a direct mention. Linked channel discussion comments retain their channel-post thread; unlinked group messages get an independent group context.
- Channel posts, assistant messages, and reactions use an outbound-message check to prevent the bot from replying to its own messages.
- message_reaction, message_reaction_count, and chat_member require administrator rights and explicit webhook subscription. Join-request updates require can_invite_users; boost updates require administrator rights.
- Inline queries require inline mode to be enabled in BotFather. Guest messages require guest-query support. Business messages require an active Business connection and the rights granted by that connection. Widget queries are answered only for widgets that can send queries.
- Poll state, poll answers, selected inline results, paid-media receipts, subscriptions, managed-bot notifications, and stopped-generation notifications are consumed and recorded as observed where Telegram does not provide a safe in-chat reply target.
- Shipping and pre-checkout queries are explicitly rejected. The Worker does not approve payments without a configured payment provider and verification pipeline.

Telegram only sends events the bot is permitted to receive. An update type in allowed_updates does not bypass Telegram privacy rules, administrator requirements, BotFather feature switches, Business connection permissions, or the user's own access settings.

## Migration

The production webhook is active. The old GitHub Actions collector must remain disabled because Telegram webhook delivery and polling are mutually exclusive. Telegram's \`getUpdates\` long polling and webhook delivery are mutually exclusive. After webhook activation, the old collector must not be used; GitHub Actions remains available for CI and manually queued ChatGPT operations.
