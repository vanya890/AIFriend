# AIFriend

Telegram AI assistant with Layla as its automatic persona. The intended production path is an event-driven Cloudflare Worker; GitHub Actions handles CI and one-shot administration; ChatGPT remains available for manual advanced reasoning.

## Architecture

1. Telegram delivers updates to the Cloudflare Worker through a webhook. The Worker validates Telegram's secret header and writes an idempotent inbox record to D1.
2. Cloudflare Queue buffers updates. A Durable Object serializes processing per Telegram chat, preventing concurrent replies inside the same conversation.
3. D1 stores the full chat history, inbox/outbox state, channel-to-discussion links and memory state. Private profile memory is keyed by Telegram user ID and is injected only in that user's private chat.
4. The development Worker handles messages, linked channel discussion forwards, channel edits, reactions, callbacks, Business updates and supported auxiliary events. Production v14 handles the tested message/discussion path. Direct channel posts never produce standalone replies; automatic forwards in linked discussion groups are the reply roots.
5. Groq handles normal text, vision, audio transcription, audio translation, short supported-language speech output, and on-demand tool use. The exact model route is described below.
6. GitHub Actions is not the always-on Telegram server. It runs tests, deploys reviewed Worker changes, and performs explicitly requested one-shot administrative or manual-reply operations.
7. ChatGPT remains available in this session for advanced analysis and manual replies. It is not called through an OpenAI API key and is not an automatic fallback for Groq failures.

Telegram webhook delivery and getUpdates polling are mutually exclusive. Once the webhook is verified, the legacy Actions collector must not be run.

## Model and capability routing

- Routine text: openai/gpt-oss-120b, with automatic fallback to openai/gpt-oss-20b. Production v17 per-user memory consolidation uses 20B to control cost; routine text uses 120B with the 20B failure fallback.
- Images: qwen/qwen3.8-27b through GROQ_VISION_MODEL. It is currently a preview model, so keep its use limited to actual image inputs.
- Normal speech recognition: whisper-large-v3-turbo through GROQ_STT_MODEL.
- Audio-to-English translation: whisper-large-v3 through the Groq audio/translations endpoint, only when the audio caption contains /translate or asks to translate into English.
- Speech synthesis: Groq Orpheus for short English or Saudi Arabic replies only. It returns WAV; the Cloudflare Worker sends it as an audio document. Russian speech is transcribed, but Russian TTS is not supported by Orpheus.
- On-demand tools: /search or explicit up-to-date search requests use groq/compound-mini; /research uses groq/compound for multi-step research. /calc and explicit complex calculations also use Compound, which can select Web Search, Visit Website, Code Execution or Wolfram Alpha. These routes are not used for ordinary chat.

## Cloudflare activation status

The production Cloudflare Worker `aifriend-runtime` is active at version #19 (100% deployment). It requires a comment for every channel publication and supports text, images, audio transcription and video frame/audio analysis.

`main` and `dev` are synchronized after PR #50. The deployed Worker source matches the repository. The active webhook subscription was left unchanged; `/health` is successful, but a fresh channel post is still needed to verify the media path end-to-end.

See docs/cloudflare-runtime.md for deployed resources and bindings. See docs/layla-quality-evaluation.md for the response-quality baseline, rubric and RAG evaluation gates.

## GitHub Actions

- GitHub Actions runs CI and regression tests on pushes and pull requests.
- Manual-reply commands remain one-shot and use the private AgentSharedMemory queue.
- The old getUpdates collector is a migration fallback only. Keep it disabled after Telegram webhook activation; never run it at the same time as the webhook.
- GitHub Actions jobs must stay bounded and exit. Do not simulate a permanent server by chaining multi-hour workflows.

## Required Telegram setup

- Create a bot with @BotFather and store its token as the Cloudflare Worker secret `TELEGRAM_BOT_TOKEN`. An Actions secret is needed only for legacy one-shot workflows.

- Link a discussion group to each channel and add the bot to that group as an administrator with permission to send messages.
- The Worker replies inside the discussion group. It does not need permission to publish standalone messages in the broadcast channel.
- A bot that is an administrator in the linked discussion group receives ordinary group messages (except messages from other bots), even with privacy mode enabled. Disabling privacy mode is only an alternative when the bot is not an administrator but still needs to read all group messages.
- A user must open the bot and send /start before the bot can send them private replies.

## Channel post and discussion correlation

- One logical channel post is identified by `channel_id:post_id`.
- Telegram automatically forwards each channel post into the linked discussion group. The automatic Worker path uses that forwarded root as the reply target; Telegram displays Layla's reply as a comment under the publication. Direct channel_post updates never receive a standalone channel message.
- The manual ChatGPT path stores the forwarded message as context-only and replies to a distinct user comment, not to the root itself.
- Comments and nested replies inherit the root's canonical channel-post identity through the discussion group's message-ID map. Anonymous channel-authored messages without reply/thread metadata are mapped only when exactly one known post from that channel exists in the discussion group; ambiguous cases remain unlinked.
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
- Add TELEGRAM_BOT_TOKEN as an Actions secret only if the legacy one-shot manual-reply workflow is used; production uses the Cloudflare Worker secret.
- Production Cloudflare secrets are configured in the Worker: `TELEGRAM_BOT_TOKEN`, `GROQ_API_KEY` and `TELEGRAM_WEBHOOK_SECRET`. Do not duplicate them in GitHub Actions unless a specific legacy one-shot workflow requires them.
- The Worker uses openai/gpt-oss-120b for normal text by default and falls back to openai/gpt-oss-20b only if the primary model fails. Optional Worker variables can override GROQ_MODEL, GROQ_VISION_MODEL, GROQ_STT_MODEL and GROQ_STT_TRANSLATION_MODEL.
- Speech synthesis can be disabled with GROQ_TTS_ENABLED=false. English and Saudi Arabic use language-specific GROQ_TTS_ENGLISH_MODEL / GROQ_TTS_ENGLISH_VOICE or GROQ_TTS_ARABIC_MODEL / GROQ_TTS_ARABIC_VOICE settings; Russian is transcribed but remains text-only because Orpheus does not support Russian.
- On-demand tools: /search or explicit up-to-date web-search requests use groq/compound-mini; /research uses groq/compound for multi-step research. /calc and explicit complex calculations also use Compound, which can select Web Search, Visit Website, Code Execution or Wolfram Alpha. These routes are not used for ordinary chat.

The shared-memory token is used only by checkout/push operations against the private runtime branch. Never place it in source files, Issues, workflow inputs, or logs.

## Context storage

- Private runtime repository: vanya890/AgentSharedMemory.
- Runtime branch: aifriend-runtime.
- Per-chat context: temporary/aifriend/chats/<chat_id>.json.
- The legacy AgentSharedMemory collector retains a 500-message working buffer. The live production Worker v20 supplies 25 recent messages plus a per-thread Summary of older history.
- ChatGPT image descriptions are stored separately under temporary/aifriend/media-memory/<chat_id>.json. This avoids write conflicts between the Telegram worker and ChatGPT.
- ChatGPT-owned outgoing commands: temporary/aifriend/commands/<command_id>.json.
- Confirmed sends: temporary/aifriend/commands/sent/<command_id>.json.
- Rejected or uncertain sends: temporary/aifriend/commands/failed/<command_id>.json.
- Commands being sent: temporary/aifriend/commands/processing/<command_id>.json.
- The private runtime branch is operational state and must not be merged into main.

Private messages, linked discussion-group message bodies, sender metadata, file IDs, and bot replies are never written to the public data/state.json or to public command Issues. The current public snapshot and legacy Issue #1 were redacted, but earlier Git commits may still contain previously committed test messages; editing the current snapshot does not rewrite public Git history.

## Legacy GitHub Actions message diagnostics

- Incoming text is stored exactly as received in the private per-chat context. Captions are stored as the message body with `text_source: "caption"`; Telegram formatting entities are retained separately.
- Messages without a text body are not assigned invented placeholder text. Their `content_type` records the Telegram media or service-message type, and `text` is `null`.
- The one-shot collector reports aggregate content diagnostics (update types, content types, and counts of text/caption/body-less messages). These diagnostics intentionally omit message text, chat IDs, usernames, and file IDs.
- A diagnostic count of body-less messages means Telegram delivered a media/service update without a text or caption. It does not prove that a separate text comment was delivered; compare the test comment with the incoming update count and Telegram-side delivery conditions.

## Legacy GitHub Actions image and video processing

- Telegram photos and image documents (JPEG, PNG, GIF, WebP) are downloaded up to 8 MiB.
- Telegram videos, video notes, animations, and video documents (MP4, WebM, MOV, MKV) are downloaded up to 20 MiB.
- Videos are kept as original files and passed through FFmpeg. Up to eight representative frames are extracted at one frame per second and scaled to at most 1280 pixels wide for visual analysis.
- Originals and extracted frames are uploaded together as `telegram-media-<run_id>` Actions artifacts with one-day retention. Private chat context stores only artifact metadata and file names.
- FFmpeg is installed by the one-shot collector workflow. If extraction fails, collection fails before the Telegram offset is committed, so the update can be collected again.
- Never construct or expose a tokenized Telegram download URL. Do not claim media was analyzed unless the actual image or extracted video frames were loaded into the model's visual context.
- Durable visual descriptions belong in the separate private media-memory file, never in the public shared memory.

## Cloudflare runtime

The event-driven Telegram runtime runs on Cloudflare Workers, Queues, Durable Objects and EU-jurisdiction D1. See [`docs/cloudflare-runtime.md`](docs/cloudflare-runtime.md) for deployed resources, bindings and release status. Production is Worker v20. D1 RAG, isolated per-user memory, response-style guardrails, strict secret redaction, nested-comment resolution, automatic channel-post comments, multimodal image/audio/video processing and periodic Telegram typing indicators are deployed.

## Voice, speech and Layla

AIFriend's automatic assistant persona is **Layla**: confident, observant and independent, with dry humor and a light tsundere edge. Sarcasm is optional, not a mandatory ingredient in every reply.

- Telegram voice messages, audio messages and audio documents are downloaded to the runner's temporary media directory and transcribed through Groq Speech-to-Text.
- Default STT model: `whisper-large-v3-turbo`. Override with Actions variable `GROQ_STT_MODEL`.
- Text-only messages use `openai/gpt-oss-120b` by default, with `openai/gpt-oss-20b` only as a failure fallback. Events with available images or extracted video frames use `qwen/qwen3.8-27b`. Audio is transcribed first with `whisper-large-v3-turbo`, then routed to the text model unless it also contains images.
- Groq Orpheus TTS currently supports English and Saudi Arabic only, and accepts at most 200 characters per request. A voice reply is attempted for incoming voice messages only when the detected language is supported and the answer fits. Russian voice input is transcribed, but its response remains text because Groq Orpheus does not support Russian.
- The Cloudflare Worker sends Orpheus WAV output as an audio document; it does not run FFmpeg. If synthesis fails or hits a quota, the normal text reply is still sent.
- Channel publication roots are always sent through the comment-generation path, including short/test captions and media-only posts. A `NO_REPLY` result triggers one focused retry and then a non-silent fallback comment.
- Channel photos are downloaded and passed to Groq Vision. Audio posts and audio documents are transcribed with Groq Whisper before comment generation.
- Videos up to Telegram Bot API's 20 MiB download ceiling are processed with the Cloudflare `MEDIA` binding: up to three representative JPEG frames are extracted, and up to the first 60 seconds of the audio track are transcribed. The frames and transcript are passed together with the caption to Groq. If extraction fails, the Telegram thumbnail and caption are used when available; the bot never claims to have inspected unavailable frames.
- The `MEDIA` binding's video transformations are currently in Cloudflare's public beta and are documented as unbilled while the binding remains in beta. Re-check Cloudflare's billing terms before beta status changes.
- Production v17 per-user memory is keyed by Telegram `user_id` and injected only in that user's private chat. Cross-user memory retrieval and shared participant memory are disabled.
- Production v17 redacts strict secrets before Queue/D1 storage. Voice audio still passes through STT before the resulting transcript can be redacted.
- Production v17 RAG searches at most 20 older messages from the same chat, thread and sender, then injects at most three locally ranked snippets. It uses D1 only: no embeddings, Vectorize, Workers AI or extra Groq request for retrieval.
- Production v17 thread summaries are scoped to one chat/thread; the latest 25 messages remain verbatim and older history is summarized in batches of 20. Per-user profile consolidation runs after 20 new messages.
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
