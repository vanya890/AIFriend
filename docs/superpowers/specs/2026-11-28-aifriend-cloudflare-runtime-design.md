# AIFriend Cloudflare Runtime Design

## Intent

Replace periodic GitHub Actions polling with an event-driven Telegram webhook while keeping GitHub Actions for CI, deployment checks, backups and manual administrative tasks. The bot must respond quickly, preserve Layla's persona, and keep each conversation's private context and memory isolated.

## Goals

- Accept Telegram updates through an authenticated HTTPS webhook and acknowledge only after durable queue insertion.
- Process events asynchronously through Cloudflare Queues and a per-chat Durable Object.
- Use D1 in the EU jurisdiction for message context, inbox deduplication, thread mappings, memory and delivery records.
- Route routine text and memory consolidation through openai/gpt-oss-20b by default, with openai/gpt-oss-120b as an explicit higher-quality override. Vision uses qwen/qwen3.8-27b; STT uses whisper-large-v3-turbo; Orpheus TTS is restricted to supported English and Saudi Arabic.
- Keep short-term context bounded; consolidate long-term memory only after 20 new user messages or an explicit remember request.
- Preserve duplicate-send safety and isolate discussion memories by Telegram user ID.
- Keep GitHub Actions as a non-runtime control plane and retain the existing manual ChatGPT operation path during migration.

## Non-goals

- Do not use a permanently running GitHub Actions job or self-restarting Actions chain as a server.
- Do not store Telegram message bodies, transcripts or memories in the public AIFriend repository.
- Do not pretend Groq Orpheus supports Russian TTS. Russian voice input is transcribed; Russian responses remain text.
- Video frame extraction is not part of the first Cloudflare runtime rollout because the existing FFmpeg path is specific to the Actions runner. The webhook runtime must not claim to have inspected video frames it did not decode.

## Architecture

1. Telegram sends updates to a Cloudflare Worker webhook protected by Telegram's `secret_token` header.
2. The webhook deduplicates each `update_id` in D1, sends the update to a Cloudflare Queue, then acknowledges Telegram.
3. A Queue consumer routes the update to a Durable Object named by Telegram chat ID.
4. Each Durable Object persists a local pending queue and schedules an alarm. It processes one event at a time for that chat, preventing concurrent replies from racing.
5. The Durable Object writes private message context, discussion thread links, outbox records and long-term memory to the EU D1 database.
6. Groq performs text/vision completions and audio transcription; Telegram Bot API delivers text and supported audio-document output.
7. Unrecoverable queue deliveries go to a dedicated dead-letter queue. Uncertain Telegram sends are not blindly retried.

## Resource ownership

- Worker: `aifriend-runtime`
- Queue: `aifriend-events`
- Dead-letter queue: `aifriend-dead-letter`
- D1: `aifriend-state`, jurisdiction `eu`
- Durable Object class: `ChatActor`
- Secrets: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `GROQ_API_KEY`

## Security and privacy

- Validate Telegram's webhook secret header before parsing or persisting updates.
- Never log tokens, raw messages, transcripts, image bytes, or model prompts.
- Keep bot data in EU-jurisdiction D1. Telegram and Groq remain external processors, so EU storage does not imply end-to-end EU processing.
- Ignore bot-authored, anonymous sender-chat, and unrelated group messages.
- In groups, only process comments linked to a known channel discussion post.
- Keep group long-term memory keyed by Telegram user ID; never share one member's memory with another.
- Store only stable, explicitly stated facts. Exclude credentials and sensitive personal data.

## Migration and acceptance

- Deploy the Worker and resources without changing Telegram's webhook until secrets and health checks are configured.
- Configure secrets outside Git; never request that credentials be pasted into chat.
- Set Telegram's webhook only after the deployed endpoint passes health checks.
- Verify webhook authentication, queue delivery, D1 deduplication, per-chat ordering, private/group isolation, STT, Groq response generation and Telegram delivery.
- Keep the old collector disabled only after live message tests pass. Keep manual command execution and GitHub CI operational.
