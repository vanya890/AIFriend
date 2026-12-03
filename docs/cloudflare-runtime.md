# Cloudflare Telegram Runtime

AIFriend's event-driven runtime is hosted on Cloudflare.

## Current release status

- Production Worker `aifriend-runtime` is active at version **#20**, version ID `d21443f2-da73-433d-a16f-fedb902d73dc`, deployed 2026-12-03. Deployment ID: `f0bae06a-488d-4cdb-a702-8b0e5f04e1be`.
- The automatic-forward discussion routing remains unchanged. Worker v20 adds periodic Telegram typing indicators; v19 introduced mandatory channel comments and multimodal image/audio/video analysis.
- GitHub `main` and `dev` are synchronized after merging PR #50. The deployed Worker source matches `cloudflare/worker.js` on both branches.
- Versions #15-#16 added D1 RAG, isolated per-user memory, response-style guardrails, strict secret redaction and nested/anonymous discussion-thread resolution. PR #49 introduced mandatory channel comments and media processing; PR #50 hardened video fallback and frame sampling. GitHub Actions remains the CI and manual-administration plane; Telegram delivery is handled by the Worker.
- Worker bindings, compatibility date/flags, D1, Queue and Durable Object namespace were preserved. All three RAG/thread-resolution indexes already exist in production D1.
- The active Telegram webhook subscription was not changed. The previous channel-post delivery path was confirmed before v19; no new channel publication has arrived since the v19 deployment, so live media validation remains pending.
- Two inbox records from 2026-11-28 were still marked queued despite having no linked message/outbox and exceeding the Queue's 24-hour Free retention. They were marked `expired` with `stale_queue_expired`; the audit rows were retained.
- PRs #45, #46, #47, #49 and #50 are merged; there are no open PRs. Historical remote feature branches that are not merged into `main` were preserved rather than deleted.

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
- \`ADMIN_SETUP_TOKEN\`: is not currently configured. Add it only if webhook re-registration is deliberately required, then remove it immediately.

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

Production Worker `aifriend-runtime` version **#19** is active. The deployed source is the same `cloudflare/worker.js` committed to GitHub `main` and `dev`. The upload replaced script content only; existing bindings, compatibility date/flags, D1 database, Queue and Durable Object namespace were preserved.

- Webhook validates Telegram's `X-Telegram-Bot-Api-Secret-Token` header before queuing data.
- Direct `channel_post` and `edited_channel_post` updates are context-only. The automatic forward into the linked discussion group is processed as the post's root; Layla replies to that root inside the discussion group, so Telegram renders the answer as a comment rather than a standalone channel post.
- User comments are answered by replying to the comment's own Telegram message ID. Nested replies recover their thread from the stored parent message. Anonymous channel-authored messages without reply/thread metadata are mapped only when exactly one known post from that channel exists in the discussion group; ambiguous cases remain unlinked. Auxiliary callback/reaction events retain their original target.
- D1 stores inbox/outbox delivery state, messages, `thread_links`, per-user profiles and per-thread summaries. The legacy `long_term_memory` table is retained as a migration source.
- The latest 25 messages are passed verbatim, with a per-thread Summary for older context. Summary consolidation starts after 45 context rows and folds the oldest 20 rows into a cumulative Summary of up to 4000 characters.
- Per-user profile memory is keyed by Telegram user ID, consolidates after 20 new messages and is injected only in that user's private chat. Group prompts never receive private profile facts.
- RAG retrieves at most 20 older messages from the same chat, thread and sender, joins Layla's original reply, ranks locally and injects at most three relevant snippets. It uses indexed D1 queries only: no embeddings, Vectorize, Workers AI or additional Groq request for retrieval.
- Cross-user memory retrieval and shared participant memory are disabled. One participant's private history is never loaded into another participant's prompt.
- Strict secrets (passwords, API keys, tokens, cookies, OTPs, private keys, seed/recovery phrases and payment data) are redacted before updates enter the Queue and before transcripts/replies are stored. Voice audio still passes through STT before the resulting transcript is redacted.
- Routine text uses `openai/gpt-oss-120b` with `openai/gpt-oss-20b` as the failure fallback. Per-user memory consolidation uses 20B directly to control cost. Images and extracted video frames use `qwen/qwen3.8-27b`; voice and extracted video audio use `whisper-large-v3-turbo`.
- Ordinary replies have a dynamic token budget: short messages receive a small budget, while explicit research/calculation requests retain a larger one. Channel publication roots are not filtered by short or test-like captions. A channel `NO_REPLY` result triggers one focused retry and then a safe fallback comment.
- Layla's prompt favors concise, context-specific replies. Dry humor is optional, metaphors are not stacked, forced follow-up questions are discouraged, and feminine grammatical self-reference is required.
- Groq Speech-to-Text uses `whisper-large-v3-turbo` for normal voice messages. Add the caption `/translate` or “Переведи на английский” to use the `audio/translations` endpoint with `whisper-large-v3`.
- Groq Orpheus TTS supports English and Saudi Arabic only and accepts up to 200 characters. It returns WAV; the Worker sends it as a clearly labelled audio document. Russian voice messages are transcribed, but responses remain text.
- Channel photos are downloaded and passed to Groq Vision. Audio posts and audio documents are transcribed with Groq Whisper before comment generation.
- Videos up to Telegram Bot API's 20 MiB download ceiling are processed with the Cloudflare `MEDIA` binding. The Worker extracts up to three representative JPEG frames and up to the first 60 seconds of the audio track. Groq Vision receives the frames and Whisper receives the extracted audio; both results are combined with the publication caption.
- If video extraction fails, the Worker falls back to the Telegram thumbnail and caption when available. It must not claim to have inspected unavailable frames or audio.
- The `MEDIA` binding is currently in Cloudflare's public beta; Cloudflare documents binding transformations as unbilled during beta. Re-check billing before beta status changes.
- Uncertain Telegram send results are marked `delivery_unknown` and are not blindly retried.
- Queue consumer retries failed dispatches and sends exhausted messages to `aifriend-dead-letter`.

Worker v20 is deployed at 100%. `/health` is healthy; all seven bindings are preserved. Automated tests pass; the typing indicator's visual appearance still needs confirmation in a Telegram client.

## Telegram update support

Worker v20 code supports the update types listed in `TELEGRAM_ALLOWED_UPDATES`, including channel posts/edits, ordinary and Business messages, guest messages, reactions, callbacks, inline/widget queries, membership and join-request changes, boosts, polls, payment updates, subscriptions and bot-management events.

- The active Telegram webhook subscription was deliberately left unchanged during this deployment. Only update types already subscribed by Telegram will arrive; auxiliary update types require a deliberate webhook re-registration.
- Direct `channel_post` and `edited_channel_post` updates are stored as context-only and never trigger a standalone bot post in the broadcast channel.
- The automatic forward of a new channel post into its linked discussion group becomes the processing root. Layla replies to that forwarded root message, which makes Telegram display the response as a comment under the original publication.
- Edited messages and posts update the existing context record instead of creating a second copy.
- Ordinary group messages are processed even without a direct mention. Linked channel discussion comments retain their channel-post thread; unlinked group messages get an independent group context.
- Channel posts, assistant messages and reactions use an outbound-message check to prevent the bot from replying to its own messages.
- `message_reaction`, `message_reaction_count` and `chat_member` require administrator rights and explicit webhook subscription. Join-request updates require `can_invite_users`; boost updates require administrator rights.
- Inline queries require inline mode in BotFather. Guest messages require guest-query support. Business messages require an active Business connection and its granted rights. Widget queries are answered only for widgets that can send queries.
- Poll state, poll answers, selected inline results, paid-media receipts, subscriptions, managed-bot notifications and stopped-generation notifications are consumed and recorded as observed where Telegram does not provide a safe in-chat reply target.
- Shipping and pre-checkout queries are explicitly rejected. The Worker does not approve payments without a configured payment provider and verification pipeline.

Telegram only sends events the bot is permitted to receive. An update type in `allowed_updates` does not bypass Telegram privacy rules, administrator requirements, BotFather feature switches, Business connection permissions or the user's own access settings.

## Migration

The production webhook is active. The old GitHub Actions collector must remain disabled because Telegram webhook delivery and polling are mutually exclusive. Telegram's \`getUpdates\` long polling and webhook delivery are mutually exclusive. After webhook activation, the old collector must not be used; GitHub Actions remains available for CI and manually queued ChatGPT operations.

## Workers Free budget

The implementation deliberately stays within the existing Cloudflare product set. It does not add Vectorize, Workers AI, AI Search, R2 or another paid retrieval service.

Current documented Workers Free limits:
- Workers: 100,000 requests/day, 10 ms CPU per invocation and 50 subrequests per invocation.
- D1: 5 million rows read/day, 100,000 rows written/day, 500 MB per database and 5 GB total account storage.
- Queues: 10,000 operations/day; message retention is fixed at 24 hours on the Free plan.
- SQLite-backed Durable Objects: 5 GB account storage and up to 100 Durable Object classes on the Free plan.

Official references:
- [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)
- [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/)
- [D1 limits](https://developers.cloudflare.com/d1/platform/limits/)
- [Queues pricing](https://developers.cloudflare.com/queues/platform/pricing/)
- [Queues limits](https://developers.cloudflare.com/queues/platform/limits/)
- [Durable Objects limits](https://developers.cloudflare.com/durable-objects/platform/limits/)

The bot uses one Worker, one D1 database, one Queue and one SQLite Durable Object class. RAG retrieval is an indexed D1 query over at most 20 older messages and does not create embeddings or invoke another AI service. Profile and thread summaries run only at message-count thresholds and use the existing Groq integration, not Workers AI.

The current production sample is small (six sent Outbox records and 38 stored message rows at the time of the audit). That is not an account-wide usage measurement. After deploying RAG, monitor D1 rows read/written, Queue operations and Worker CPU in the Cloudflare dashboard; if usage approaches the Free limits, reduce retrieval frequency/candidate count before considering an upgrade.

## Repository branch audit

The active long-lived branch structure is `main` + `dev`. Both are synchronized after PR #50; PRs #45, #46, #47, #49 and #50 are merged, and there are no open PRs.

Seven remote branches were deleted because `git cherry` confirmed that their changes were already patch-equivalent to `main`:
- `fix/aifriend-image-memory`
- `cleanup/remove-retired-bootstrap-workflow`
- `fix/control-issue-concurrency`
- `fix/force-stop-legacy-live-worker`
- `fix/initialize-raw-update-storage`
- `fix/live-session-cancel-stale`
- `fix/live-worker-diagnostics`

Sixteen other remote branches remain because they contain unique commits. They are historical snapshots from the pre-Cloudflare GitHub Actions/Live Worker architecture. Whole-branch diffs against current `main` show that merging them would remove the current Cloudflare Worker and/or D1 schema. They were not merged or deleted.

Grouped by purpose:
- Legacy Groq-on-Actions automation: `feat/groq-primary`, `fix/groq-only-new-events`, `fix/groq-thread-context`
- Video/FFmpeg experiments: `feature/video-visual-analysis`, `fix/video-replay-ffmpeg`
- Raw update capture and replay workflows: `fix/raw-telegram-update-capture`, `fix/replay-archived-telegram-updates`, `fix/serialize-replay-workflow`, `fix/serialize-replay-workflow-ci`
- Legacy worker, ingestion and manual-operation work: `cleanup/unify-one-shot-workers`, `docs/aifriend-single-control-issue`, `fix/anonymous-discussion-authors`, `fix/channel-comments-without-thread-id`, `fix/comment-ingestion-reliability`, `fix/private-telegram-send-diagnostics`, `restore/request-only-workers`

The relevant discussion-thread logic from the current `src/threads.js` was adapted into Cloudflare Worker v16: nested replies inherit the stored parent thread, and anonymous channel-authored messages without thread metadata are mapped only when exactly one known post can match. Ambiguous cases remain unlinked. No unique branch work was discarded.


## Worker v19: channel comments and multimodal publication analysis (2026-12-03)

- Every automatic channel forward in the linked discussion group enters comment generation. Short captions and captions such as `Тест` are no longer discarded by a pre-generation filter.
- Channel prompts explicitly require a concise comment. If Groq returns `NO_REPLY`, the Worker retries once with a focused instruction; if it still refuses, a truthful fallback comment is sent instead of silently ignoring the post.
- Image downloads and audio transcription failures are handled without dropping the publication. The caption and known media type remain available to comment generation.
- The Worker has a Cloudflare `MEDIA` binding. For videos within Telegram Bot API's 20 MiB download ceiling, it requests a nine-frame JPEG storyboard (opening, intermediate and near-end moments) and extracts up to 60 seconds of audio. Frames are passed to Groq Vision; extracted audio is transcribed with Groq Whisper. The caption, transcript and frames are combined in one comment-generation context.
- When frame extraction fails, the Worker falls back to Telegram's thumbnail if present. It never tells Layla to claim that she watched frames that were not actually extracted. Audio extraction/transcription failure does not suppress the comment.
- The `MEDIA` binding is documented by Cloudflare as public open beta, with binding operations unbilled during beta. This is a temporary pricing condition, not a permanent free-tier guarantee. Re-check the current terms before beta ends; no paid Cloudflare service was added.
- Telegram Bot API `getFile` currently limits bot downloads to 20 MiB. Longer or larger videos therefore remain unsupported by this path unless Telegram's Bot API limits or the transport architecture change.

- While a reply is being prepared, the Worker calls Telegram `sendChatAction` with `typing` immediately, then refreshes it every four seconds. The five-second Telegram action window is therefore renewed during long model, media and memory operations.
- Typing actions are scoped to the current chat, forum topic and Business connection when applicable. They stop as soon as the answer is ready to send and are also cancelled in a `finally` block on every early return or error. Failed typing requests are logged without blocking answer generation (three-second request timeout).

Validation before release: `npm run check` and `npm test` must pass. End-to-end production tests must include text, photo, audio document/voice, and a video with an audible track; verify the reply is attached to the linked discussion root and inspect D1 inbox/outbox delivery status.
