# AIFriend

Telegram AI assistant: Groq powers automatic replies, while ChatGPT remains available for manual advanced reasoning and visual analysis. All GitHub Actions workers are one-shot.

## Architecture

1. The live Telegram runtime is Cloudflare Worker `aifriend-runtime` with a Telegram webhook, Cloudflare Queue, one Durable Object per chat or event actor, and EU-jurisdiction D1.
2. The webhook subscribes to all currently supported Telegram Bot API update types. Message events include private messages, group messages, channel posts and edits, Business messages, and guest messages. Other updates include reactions, callbacks, inline/widget queries, membership changes, boosts, polls, and payment notifications.
3. Groq generates automatic replies. New channel posts are processed through Telegram's automatic forward into the linked discussion group; Layla replies to that discussion-root message, so Telegram displays the response as a comment under the publication. Direct channel updates are context-only and never receive a standalone channel post from the bot. Group messages are considered even without a direct mention. Bot-authored outgoing messages are identified to prevent reply loops.
4. ChatGPT remains available for manual advanced reasoning, full visual analysis, reviewing Groq responses, and explicitly requested manual operations.
5. GitHub Actions is used for CI and manual administration. The legacy `getUpdates` collector must not run while the Telegram webhook is active.

The Worker processes every update type Telegram is allowed to deliver to this bot. Telegram permissions and BotFather feature settings still determine which events are actually available.

## GitHub Actions and manual operations

Use the single permanent control Issue: https://github.com/vanya890/AIFriend/issues/32, titled [aifriend-control] Telegram Session Control.

- GitHub Actions runs CI and explicit manual operations only.
- Do not request `collect_updates`: the legacy `getUpdates` collector is incompatible with the active Telegram webhook.
- Manual private commands and archived update replays remain available through the existing control workflow. Never include private message text, chat IDs, file IDs, reply text, or credentials in public Issue comments.

## Required Telegram setup

- Create a bot with @BotFather and store its token as Actions secret TELEGRAM_BOT_TOKEN.
- Add the bot to each target channel as an administrator with permission to post messages.
- Link a discussion group to each channel and add the bot there as an administrator.
- A bot that is an administrator in the linked discussion group receives ordinary group messages (except messages from other bots), even with privacy mode enabled. Disabling privacy mode is only an alternative when the bot is not an administrator but still needs to read all group messages.
- A user must open the bot and send /start before the bot can send them private replies.

## Channel post and discussion correlation

- One logical channel post is identified by `channel_id:post_id`.
- Telegram automatically forwards each channel post into the linked discussion group. AIFriend stores that forwarded message as a context-only discussion root, not as a second prompt.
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
- Optional Actions variables: `GROQ_MODEL` (default `openai/gpt-oss-120b`), `GROQ_VISION_MODEL` (default `qwen/qwen3.8-27b`), and `GROQ_STT_MODEL` (default `whisper-large-v3-turbo`).
- Speech synthesis can be disabled with `GROQ_TTS_ENABLED=false`; optional `GROQ_TTS_MODEL` and `GROQ_TTS_VOICE` select a supported Orpheus voice.

The shared-memory token is used only by checkout/push operations against the private runtime branch. Never place it in source files, Issues, workflow inputs, or logs.

## Context storage

- Private runtime repository: vanya890/AgentSharedMemory.
- Runtime branch: aifriend-runtime.
- Per-chat context: temporary/aifriend/chats/<chat_id>.json.
- Each chat stores the latest 50 messages plus a separate bounded pending queue.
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

The active event-driven Telegram runtime runs on Cloudflare Workers, Queues, Durable Objects and EU-jurisdiction D1. See [`docs/cloudflare-runtime.md`](docs/cloudflare-runtime.md) for the deployed resources, required secrets and webhook activation procedure. The production Worker is active at version #14; the channel-comment routing fix was confirmed by the user on 2026-12-03. The development source in `cloudflare/worker.js` is not deployed and must be reconciled with production before rollout.

## Voice, speech and Layla

AIFriend's automatic assistant persona is **Layla**: confident, cheeky, cynical, sarcastic and lightly tsundere, while remaining considerate when a person needs real help.

- Telegram voice messages, audio messages and audio documents are downloaded to the runner's temporary media directory and transcribed through Groq Speech-to-Text.
- Default STT model: `whisper-large-v3-turbo`. Override with Actions variable `GROQ_STT_MODEL`.
- Text-only messages use `openai/gpt-oss-120b`. Events with available images or extracted video frames use `qwen/qwen3.8-27b`. Audio is transcribed first, then routed to the text model unless it also contains images.
- Groq Orpheus TTS currently supports English and Saudi Arabic only, and accepts at most 200 characters per request. A voice reply is attempted for incoming voice messages only when the detected language is supported and the answer fits. Russian voice input is transcribed, but its response remains text because Groq Orpheus does not support Russian.
- Orpheus returns WAV. The worker converts it to MP3 using FFmpeg; Telegram accepts MP3 for voice messages. If synthesis fails or hits a quota, the normal text reply is still sent.
- Long-term memory is private and stored per direct chat or per Telegram user in a group: `AgentSharedMemory/temporary/aifriend/memory/<memory-key>.json`. It stores a compact summary and stable facts, not raw conversation logs.
- Memory is consolidated after 20 new user messages, or immediately when someone explicitly asks Layla to remember something. Sensitive data and secrets are excluded. Group memories are isolated by Telegram user ID.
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
