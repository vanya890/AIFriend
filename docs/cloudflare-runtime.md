# Cloudflare Telegram Runtime

AIFriend's event-driven runtime is hosted on Cloudflare. GitHub Actions remains the CI and manual-administration plane; Telegram message delivery is handled by the Worker.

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
- \`ADMIN_SETUP_TOKEN\`: a temporary one-time setup token used only for the two admin routes below. Delete this secret after webhook registration is verified.

Do not put any of these values in GitHub files, Issues, workflow inputs, commits, chat messages, or logs.

Optional non-secret Variables:

- \`GROQ_MODEL\`: defaults to \`openai/gpt-oss-120b\`.
- \`GROQ_VISION_MODEL\`: defaults to \`qwen/qwen3.8-27b\`.
- \`GROQ_STT_MODEL\`: defaults to \`whisper-large-v3-turbo\`.
- \`GROQ_TTS_ENABLED\`: defaults to enabled.
- \`GROQ_TTS_MODEL\` and \`GROQ_TTS_VOICE\`: optional supported Orpheus settings.

Cloudflare creates a new Worker version when a Secret is changed. The required bindings and Durable Object migration are already provisioned.

## Register Telegram webhook

After all four secrets exist, register the webhook once. Use the temporary setup token shown to the account owner by the deployment agent; do not commit it.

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

After a successful registration and a live message test, delete \`ADMIN_SETUP_TOKEN\` from Worker Secrets. Keep \`TELEGRAM_WEBHOOK_SECRET\`, \`TELEGRAM_BOT_TOKEN\`, and \`GROQ_API_KEY\`.

## Runtime behavior

- Webhook validates Telegram's \`X-Telegram-Bot-Api-Secret-Token\` header before queuing data.
- D1 stores an update-ID inbox ledger; the Queue buffers work; a Durable Object serializes processing per chat.
- Text uses Groq \`openai/gpt-oss-120b\`; images use \`qwen/qwen3.8-27b\`; voice messages are transcribed with \`whisper-large-v3-turbo\`.
- Groq Orpheus TTS supports English and Saudi Arabic only and accepts up to 200 characters. It returns WAV; the Worker sends it as a clearly labelled audio document. Russian voice messages are transcribed, but responses remain text because Orpheus does not support Russian.
- Videos are identified and stored as context metadata but the first Cloudflare runtime does not extract video frames. Layla must not claim to have watched a video.
- Long-term memory is isolated by private chat or participant ID in groups. It consolidates after 20 new user messages or an explicit remember request. Sensitive personal data and credentials are excluded.
- Uncertain Telegram send results are marked \`delivery_unknown\` and are not blindly retried.
- Queue consumer retries failed dispatches and sends exhausted messages to \`aifriend-dead-letter\`.

## Migration

Do not disable the existing GitHub Actions collector before the Cloudflare secrets are configured, Telegram's webhook is registered, and actual text + voice messages have been tested. Telegram's \`getUpdates\` long polling and webhook delivery are mutually exclusive. After webhook activation, the old collector must not be used; GitHub Actions remains available for CI and manually queued ChatGPT operations.
