# AIFriend

Telegram ↔ ChatGPT bridge. No OpenAI API and no model runs inside GitHub Actions.

## Architecture

1. A single GitHub Actions Live Worker runs for up to 18 minutes per session.
2. The worker uses Telegram long polling, stores updates, and maintains private per-chat context in vanya890/AgentSharedMemory, branch aifriend-runtime.
3. ChatGPT remains the only reasoning and vision layer. It runs only when a scheduled ChatGPT task executes or when the user explicitly asks it to check/use the bot.
4. ChatGPT reads public channel events and private pending messages, inspects available image artifacts, and writes prepared commands to the private command queue.
5. The already-running worker polls that queue and sends commands through Telegram Bot API. A command does not start a new Actions run.
6. When the session ends, the worker stores its status and all offsets/context. A later scheduled task or manual request can start another session.

GitHub Actions is a transport/runtime layer. It does not generate replies or wake ChatGPT. A worker session may be active while no ChatGPT task is running; incoming messages remain queued until ChatGPT checks them.

## Starting a session

- Use the single permanent control Issue: https://github.com/vanya890/AIFriend/issues/32, titled `[aifriend-control] Telegram Session Control`.
- Never create a new `[aifriend-session]` or `[aifriend-replay]` Issue for routine control.
- To start a Live Worker, add a comment to Issue #32 containing exactly this compact JSON: `{"action":"start_live_session"}`.
- To replay archived updates, add a comment to the same Issue, for example: `{"action":"replay_archived_updates","update_ids":[380080422]}`.
- Only comments by `vanya890` on this exact Issue trigger runs. The control Issue itself stays open; comments provide the command history and Actions provides run history.
- Replay comments do not cancel an active Live Worker. A new live-session comment may replace an older running session through the shared concurrency group.
- Before adding a start comment, ChatGPT checks `temporary/aifriend/runtime/session.json`. If status is active and `expires_at` is in the future, it reuses that session rather than starting another.
- A manual session can also be started from the Live Telegram Session workflow using `workflow_dispatch`.
- Legacy `[aifriend-session]` and `[aifriend-replay]` Issue triggers have been retired and closed. The workflow no longer reacts to Issue creation. Do not create new ones.
- The worker is configured for 18 minutes, leaving a safety margin under the 20-minute Actions job timeout.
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

The shared-memory token is used only by checkout/push operations against the private runtime branch. Never place it in source files, Issues, workflow inputs, or logs.

## Context storage

- Private runtime repository: vanya890/AgentSharedMemory.
- Runtime branch: aifriend-runtime.
- Per-chat context: temporary/aifriend/chats/<chat_id>.json.
- Each chat stores the latest 50 messages plus a separate bounded pending queue.
- ChatGPT image descriptions are stored separately under temporary/aifriend/media-memory/<chat_id>.json. This avoids write conflicts between the Telegram worker and ChatGPT.
- Worker-owned session status: temporary/aifriend/runtime/session.json.
- ChatGPT-owned outgoing commands: temporary/aifriend/commands/<command_id>.json.
- Confirmed sends: temporary/aifriend/commands/sent/<command_id>.json.
- Rejected or uncertain sends: temporary/aifriend/commands/failed/<command_id>.json.
- Commands being sent: temporary/aifriend/commands/processing/<command_id>.json.
- The private runtime branch is operational state and must not be merged into main.

Private messages, linked discussion-group message bodies, sender metadata, file IDs, and bot replies are never written to the public data/state.json or to public command Issues. The current public snapshot and legacy Issue #1 were redacted, but earlier Git commits may still contain previously committed test messages; editing the current snapshot does not rewrite public Git history.

## Telegram message bodies and diagnostics

- Incoming text is stored exactly as received in the private per-chat context. Captions are stored as the message body with `text_source: "caption"`; Telegram formatting entities are retained separately.
- Messages without a text body are not assigned invented placeholder text. Their `content_type` records the Telegram media or service-message type, and `text` is `null`.
- The Live Worker reports aggregate content diagnostics (update types, content types, and counts of text/caption/body-less messages). These diagnostics intentionally omit message text, chat IDs, usernames, and file IDs.
- A diagnostic count of body-less messages means Telegram delivered a media/service update without a text or caption. It does not prove that a separate text comment was delivered; compare the test comment with the incoming update count and Telegram-side delivery conditions.

## Images

- Images are downloaded into a temporary directory and uploaded as GitHub Actions artifacts named telegram-media-<run_id> with one-day retention.
- Supported images: Telegram photos and image documents in JPEG, PNG, GIF, or WebP, up to 8 MiB.
- The private context retains Telegram file_id for identification. This version relies on the one-day Actions artifact for visual access; it does not yet include a command to re-download old images from Telegram. Never construct or expose a tokenized Telegram file URL.
- Do not claim an image was analyzed unless the actual image was loaded into the model's visual context.
- Durable image descriptions belong in the separate private media-memory file, never in the public shared memory.

## Private command queue and delivery safety

ChatGPT writes one command JSON file to AgentSharedMemory/temporary/aifriend/commands/<command_id>.json on branch aifriend-runtime:

    {
      "action": "send_message",
      "chat_id": 123456789,
      "text": "Reply text",
      "reply_to_message_id": 123
    }

- Use a unique command ID, preferably tg-<update_id>.
- Never put private chat data in the public session-trigger Issue.
- The live worker checks the private queue every few seconds and processes up to 20 queued commands per poll cycle.
- Before calling Telegram, it writes a private processing marker. On confirmed delivery it records the assistant reply, writes a sent marker, and removes the queued command.
- If the worker restarts while a command has a processing marker but no sent marker, it records delivery_unknown and does not resend. Telegram's sendMessage API does not provide an idempotency key, so blind retries could duplicate a reply.
- Only the allowlisted send_message action is accepted. Additional Telegram operations should be explicitly added and tested.

See CHATGPT_TASK.md for the complete scheduled-task and manual-operation protocol.
