const MAX_ERROR_DETAIL_LENGTH = 500;

export function safeErrorDetail(error, secret = process.env.TELEGRAM_BOT_TOKEN) {
  const raw = typeof error?.message === "string"
    ? error.message
    : String(error ?? "Unknown error");
  let detail = raw.replace(/\\s+/g, " ").trim();

  if (secret) detail = detail.split(secret).join("[REDACTED]");
  detail = detail.replace(/\\b\\d{5,}:[A-Za-z0-9_-]{20,}\\b/g, "[REDACTED_TELEGRAM_TOKEN]");

  return (detail || "Unspecified error").slice(0, MAX_ERROR_DETAIL_LENGTH);
}
