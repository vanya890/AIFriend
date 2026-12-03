# AIFriend

Telegram AI assistant with Layla as its automatic persona. The intended production path is an event-driven Cloudflare Worker; GitHub Actions handles CI and one-shot administration; ChatGPT remains available for manual advanced reasoning.

## Architecture

1. Telegram delivers updates to the Cloudflare Worker through a webhook. The Worker validates Telegram's secret header and writes an idempotent inbox record to D1.
2. Cloudflare Queue buffers updates. A Durable Object serializes processing per Telegram chat, preventing concurrent replies inside the same conversation.
3. D1 stores the full chat history, inbox/outbox state, per-thread summaries and per-user profiles keyed by Telegram user ID. One Layla identity spans all chats, but private profile data is isolated by user and injected only in that user's private chat.
4. Groq handles normal text, vision, audio transcription, audio translation, short supported-language speech output, and on-demand tool use. The exact model route is described below.
5. GitHub Actions is not the always-on Telegram server. It runs tests, deploys reviewed Worker changes, and performs explicitly requested one-shot administrative or manual-reply operations.
6. ChatGPT remains available in this session for advanced analysis and manual replies. It is not called through an OpenAI API key and is not an automatic fallback for Groq failures.

Telegram webhook delivery and getUpdates polling are mutually exclusive. Once the webhook is verified, the legacy Actions collector must not be run.

## Model and capability routing

- Routine text: openai/gpt-oss-120b, with automatic fallback to openai/gpt-oss-20b. Memory consolidation uses the fallback model to control cost.
- Images: qwen/qwen3.8-27b through GROQ_VISION_MODEL. It is currently a preview model, so keep its use limited to actual image inputs.
- Normal speech recognition: whisper-large-v3-turbo through GROQ_STT_MODEL.
- Audio-to-English translation: whisper-large-v3 through the Groq audio/translations endpoint, only when the audio caption contains /translate or asks to translate into English.
- Speech synthesis: Groq Orpheus for short English or Saudi Arabic replies only. It returns WAV; the Cloudflare Worker sends it as an audio document. Russian speech is transcribed, but Russian TTS is not supported by Orpheus.
- On-demand tools: /search or explicit up-to-date search requests use groq/compound-mini; /research uses groq/compound for multi-step research. /calc and explicit complex calculations also use Compound, which can select Web Search, Visit Website, Code Execution or Wolfram Alpha. These routes are not used for ordinary chat.

## Cloudflare activation status

The production Cloudflare Worker `aifriend-runtime` is active. Version #14 contains the channel-comment routing fix, and the user confirmed on 2026-12-03 that replies now appear under channel publications.

The GitHub `dev` branch contains a separate development Worker source that is not identical to production version #14. The development source contains memory/RAG, privacy and persona improvements that are **not deployed**. Production remains on Worker v14 until the dev implementation is reconciled, tested and explicitly released.

See docs/cloudflare-runtime.md for deployed resources and bindings. See docs/layla-quality-evaluation.md for the response-quality baseline, rubric and RAG evaluation gates.

## GitHub Actions

- GitHub Actions runs CI and regression tests on pushes and pull requests.
- Manual-reply commands remain one-shot and use the private AgentSharedMemory queue.
- The old getUpdates collector is a migration fallback only. Keep it disabled after Telegram webhook activation; never run it at the same time as the webhook.
- GitHub Actions jobs must stay bounded and exit. Do not simulate a permanent server by chaining multi-hour workflows.

## Required Telegram setup

- Create a bot with @BotFather and store its token as Actions secret TELEGRAM_BOT_TOKEN.
- Add the bot to each target channel as an administrator with permission to post messages.
- Link a discussion group to each channel and add the bot there as an administrator.
- A bot that is an administrator in the linked discussion group receives ordinary group messages (except messages from other bots), even with privacy mode enabled. Disabling privacy mode is only an alternative when the bot is not an administrator but still needs to read all group messages.
- A user must open the bot and send /start before the bot can send them private replies.

## Channel post and discussion correlation

- One logical channel post is identified by `channel_id:post_id`.
- Telegram automatically forwards each channel post into the linked discussion group. The automatic Worker path uses that forwarded root as the reply target; Telegram displays Layla's reply as a comment under the publication. Direct channel_post updates never receive a standalone channel message.
- The manual ChatGPT path stores the forwarded message as context-only and replies to a distinct user comment, not to the root itself.
- Comments and nested replies inherit the root's canonical channel-post identity through the discussion group's message-ID map.
- The public repository stores only IDs and the channel's own post content. Discussion comment text, authors and reply context stay in the private runtime repository.
- Edited channel posts update the existing canonical post record. They are not treated as a second post.
- ChatGPT replies to a comment in the linked discussion group, replying to that comment's message ID. It never replies to the automatic forward itself.

## Historical messages

Telegram Bot API does not expose a method for listing or reading old chat history. Admin rights allow the bot to receive new group messages, but do not grant an archive-reading method. Existing history must be supplied through a Telegram Desktop JSON export (export the channel and, separately, its linked discussion group). No user-account session, MTProto login, or userbot is used. Historical export import is a separate operation and must be validated against the actual export before it is applied; never upload private discussion history into this public repository.

## Required GitHub settings

- Enable GitHub Actions.
- Allow GitHub Actions to create and push commits in AIFriend.
- Create a fine-grained personal access token for vanya890/AgentSharedMemory only, with Contents: Read and write permission.
- Add it to AIFriend repository secrets as AGENT_SHARED_MEMORY_TOKEN.
- Add TELEGRAM_BOT_TOKEN as an Actions secret.
- Store `GROQ_API_KEY` as a repository Actions secret to enable Groq automatic replies. Never put the key in source files, Issues, workflow inputs, or logs.
- Optional Actions variables: GROQ_MODEL defaults to openai/gpt-oss-20b, GROQ_VISION_MODEL defaults to qwen/qwen3.8-27b, GROQ_STT_MODEL defaults to whisper-large-v3-turbo, and GROQ_STT_TRANSLATION_MODEL defaults to whisper-large-v3 for explicit audio-to-English translation.
- Speech synthesis can be disabled with GROQ_TTS_ENABLED=false. English and Saudi Arabic use language-specific GROQ_TTS_ENGLISH_MODEL / GROQ_TTS_ENGLISH_VOICE or GROQ_TTS_ARABIC_MODEL / GROQ_TTS_ARABIC_VOICE settings; Russian is transcribed but remains text-only because Orpheus does not support Russian.
- On-demand tools: /search or explicit up-to-date web-search requests use groq/compound-mini; /research uses groq/compound for multi-step research. /calc and explicit complex calculations also use Compound, which can select Web Search, Visit Website, Code Execution or Wolfram Alpha. These routes are not used for ordinary chat.

The shared-memory token is used only by checkout/push operations against the private runtime branch. Never place it in source files, Issues, workflow inputs, or logs.

## Context storage

- Private runtime repository: vanya890/AgentSharedMemory.
- Runtime branch: aifriend-runtime.
- Per-chat context: temporary/aifriend/chats/<chat_id>.json.
- Each chat retains a 500-message working buffer for rolling Summary generation; the model receives the latest 25 verbatim messages plus a Summary of older history. Pending updates remain separately bounded.
- ChatGPT image descriptions are stored separately under temporary/aifriend/media-memory/<chat_id>.json. This avoids write conflicts between the Telegram worker and ChatGPT.
- ChatGPT-owned outgoing commands: temporary/aifriend/commands/<command_id>.json.
- Confirmed sends: temporary/aifriend/commands/sent/<command_id>.json.
- Rejected or uncertain sends: temporary/aifriend/commands/failed/<command_id>.json.
- Commands being sent: temporary/aifriend/commands/processing/<command_id>.json.
- The private runtime branch is operational state and must not be merged into main.

Private messages, linked discussion-group message bodies, sender metadata, file IDs, and bot replies are never written to the public data/state.json or to public command Issues. The current public snapshot and legacy Issue #1 were redacted, but earlier Git commits may still contain previously committed test messages; editing the current snapshot does not rewrite public Git history.

## Telegram message bodies and diagnostics

- Incoming text is stored exactly as received in the private per-chat context. Captions are stored as the message body with `text_source: "caption"`; Telegram formatting entities are retained separately.
- Messages without a text body are not assigned invented placeholder text. Their `content_type` records the Telegram media or service-message type, and `text` is `null`.
- The one-shot collector reports aggregate content diagnostics (update types, content types, and counts of text/caption/body-less messages). These diagnostics intentionally omit message text, chat IDs, usernames, and file IDs.
- A diagnostic count of body-less messages means Telegram delivered a media/service update without a text or caption. It does not prove that a separate text comment was delivered; compare the test comment with the incoming update count and Telegram-side delivery conditions.

## Images and videos

- Telegram photos and image documents (JPEG, PNG, GIF, WebP) are downloaded up to 8 MiB.
- Telegram videos, video notes, animations, and video documents (MP4, WebM, MOV, MKV) are downloaded up to 20 MiB.
- Videos are kept as original files and passed through FFmpeg. Up to eight representative frames are extracted at one frame per second and scaled to at most 1280 pixels wide for visual analysis.
- Originals and extracted frames are uploaded together as `telegram-media-<run_id>` Actions artifacts with one-day retention. Private chat context stores only artifact metadata and file names.
- FFmpeg is installed by the one-shot collector workflow. If extraction fails, collection fails before the Telegram offset is committed, so the update can be collected again.
- Never construct or expose a tokenized Telegram download URL. Do not claim media was analyzed unless the actual image or extracted video frames were loaded into the model's visual context.
- Durable visual descriptions belong in the separate private media-memory file, never in the public shared memory.

## Cloudflare runtime

The event-driven Telegram runtime runs on Cloudflare Workers, Queues, Durable Objects and EU-jurisdiction D1. See [`docs/cloudflare-runtime.md`](docs/cloudflare-runtime.md) for deployed resources, bindings, current release status and the production/development source split. The production Worker is active at version #14; channel-comment routing was confirmed by the user on 2026-12-03. Local uncommitted memory/RAG changes are not deployed and must pass tests before rollout.

## Voice, speech and Layla

AIFriend's automatic assistant persona is **Layla**: confident, cheeky, cynical, sarcastic and lightly tsundere, while remaining considerate when a person needs real help.

- Telegram voice messages, audio messages and audio documents are downloaded to the runner's temporary media directory and transcribed through Groq Speech-to-Text.
- Default STT model: `whisper-large-v3-turbo`. Override with Actions variable `GROQ_STT_MODEL`.
- Text-only messages use `openai/gpt-oss-20b` by default; set `GROQ_MODEL=openai/gpt-oss-120b` when you prefer the larger model. Events with available images use `qwen/qwen3.8-27b`. Audio is transcribed first with `whisper-large-v3-turbo`, then routed to the text model unless it also contains images.
- Groq Orpheus TTS currently supports English and Saudi Arabic only, and accepts at most 200 characters per request. A voice reply is attempted for incoming voice messages only when the detected language is supported and the answer fits. Russian voice input is transcribed, but its response remains text because Groq Orpheus does not support Russian.
- Orpheus returns WAV. The worker converts it to MP3 using FFmpeg; Telegram accepts MP3 for voice messages. If synthesis fails or hits a quota, the normal text reply is still sent.
- Long-term user memory is keyed globally by Telegram `user_id`, so Layla recognizes the same person across private chats and groups. Her shared memory also learns non-secret facts from other chats; those facts are internal context and must never be revealed or confirmed to other users. Thread summaries remain scoped to a single chat/thread.
- Strict secrets (passwords, tokens, API keys, cookies, OTPs, private keys, recovery phrases and payment data) are redacted before text updates are queued or archived, and are excluded from memory and summaries. Voice audio still passes through STT before its transcript can be redacted.
- Per-user memory is consolidated after 20 new messages across that user's chats. Older thread history is summarized in batches of 20 while the newest 25 messages remain verbatim. Shared cross-user memory is maintained separately and is never intended for disclosure.
- The rolling short-term context remains separate from long-term memory. Chat history is never mixed between private chats or unrelated discussion threads.

## Private command queue and delivery safety

ChatGPT writes one command JSON file to AgentSharedMemory/temporary/aifriend/commands/<command_id>.json on branch aifriend-runtime:

    {
      "action": "send_message",
      "chat_id": 123456789,
      "text": "Reply text",
      "reply_to_message_id": 123
    }

- Use a unique command ID, preferably tg-<update_id>.
- Never put private chat data in the public control Issue.
- The command worker runs only after an explicit execution request and processes exactly the referenced private command.
- Before calling Telegram, it writes a private processing marker. On confirmed delivery it records the assistant reply, writes a sent marker, and removes the queued command.
- If the worker restarts while a command has a processing marker but no sent marker, it records delivery_unknown and does not resend. Telegram's sendMessage API does not provide an idempotency key, so blind retries could duplicate a reply.
- Only the allowlisted send_message action is accepted. Additional Telegram operations should be explicitly added and tested.

See CHATGPT_TASK.md for the complete scheduled-task and manual-operation protocol.
