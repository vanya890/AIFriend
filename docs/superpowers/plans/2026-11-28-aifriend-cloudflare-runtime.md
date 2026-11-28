# AIFriend Cloudflare Runtime Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deploy an event-driven AIFriend Telegram runtime on Cloudflare with fast webhook acknowledgement, queued processing, durable per-chat ordering and private long-term memory.

**Architecture:** Telegram Webhook Worker → Cloudflare Queue → per-chat Durable Object → D1 + Groq + Telegram Bot API. GitHub Actions remains the CI and manual-control plane.

**Tech Stack:** Cloudflare Workers, Queues, Durable Objects, D1 (EU jurisdiction), Telegram Bot API, Groq REST API, Node.js unit tests.

**Spec:** `docs/superpowers/specs/2026-11-28-aifriend-cloudflare-runtime-design.md`

## File Structure

- `cloudflare/worker.js` — webhook, queue consumer, Durable Object, Telegram/Groq calls, bounded context and memory.
- `cloudflare/schema.sql` — D1 schema for inbox, context, discussion thread links, durable memory and outgoing delivery records.
- `tests/cloudflare-worker.test.js` — routing, authentication, thread isolation and bounded memory helper tests.
- `.github/workflows/cloudflare-runtime-tests.yml` — checks Worker syntax and tests without deploying or requiring secrets.
- `docs/cloudflare-runtime.md` — provisioned resources, secret setup and webhook activation procedure.

## Tasks

### 1. D1 schema and deterministic helper tests
- [ ] Add D1 schema with unique Telegram update IDs and delivery command IDs.
- [ ] Add tests for Telegram update classification, group-thread resolution, memory owner keys and webhook token comparison.
- [ ] Run tests and confirm the new behavior is not yet implemented.

### 2. Worker runtime implementation
- [ ] Add authenticated webhook and durable queue enqueue.
- [ ] Add queue consumer routing to per-chat Durable Objects.
- [ ] Add alarm-driven per-chat queue processing with bounded retries.
- [ ] Add D1 context, thread mapping, outbox and long-term memory persistence.
- [ ] Add Groq text/vision and Speech-to-Text routes.
- [ ] Add Orpheus TTS only for supported languages; send WAV as a document, never mislabel WAV as MP3/voice.
- [ ] Add Telegram send logic with delivery-unknown markers and no blind retry.
- [ ] Run syntax and full tests.

### 3. Deploy Cloudflare resources
- [ ] Create EU D1 database, events queue and dead-letter queue.
- [ ] Apply D1 schema.
- [ ] Upload Worker with D1, Queue and Durable Object bindings and SQLite class migration.
- [ ] Attach the Queue consumer and enable observability.
- [ ] Verify Worker health endpoint and deployed bindings.

### 4. Secrets and Telegram activation
- [ ] Configure `TELEGRAM_BOT_TOKEN` and `GROQ_API_KEY` as Cloudflare Worker secrets through the dashboard; values must never enter chat or source control.
- [ ] Configure a high-entropy `TELEGRAM_WEBHOOK_SECRET`.
- [ ] Register the Telegram webhook with `secret_token` and the deployed Worker URL.
- [ ] Verify a live text message and a voice message end-to-end before retiring polling.

### 5. Migration and closeout
- [ ] Disable automatic polling only after live delivery is proven.
- [ ] Keep GitHub Actions CI and manual ChatGPT command workflow.
- [ ] Record deployment URL, resource IDs, health checks and remaining limitations without exposing secrets.
