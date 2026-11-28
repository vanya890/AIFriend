import fs from "node:fs/promises";
import path from "node:path";

const API = "https://api.telegram.org";

function getToken() {
  const value = process.env.TELEGRAM_BOT_TOKEN;
  if (!value) throw new Error("Missing TELEGRAM_BOT_TOKEN");
  return value;
}

async function parseTelegramResponse(response, method) {
  const result = await response.json();
  if (!response.ok || !result.ok) {
    throw new Error(`Telegram API ${method} failed: ${result.description || response.status}`);
  }
  return result.result;
}

export async function telegram(method, payload = {}) {
  const response = await fetch(`${API}/bot${getToken()}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(Math.max(25_000, ((Number(payload.timeout) || 0) + 10) * 1000))
  });
  return parseTelegramResponse(response, method);
}

export async function getUpdates(offset, timeoutSeconds = 0) {
  const timeout = Number.isSafeInteger(timeoutSeconds)
    ? Math.max(0, Math.min(50, timeoutSeconds))
    : 0;
  return telegram("getUpdates", {
    offset,
    timeout,
    allowed_updates: ["channel_post", "edited_channel_post", "message", "edited_message", "my_chat_member"]
  });
}

export async function sendMessage(chatId, text, replyToMessageId = null) {
  const payload = { chat_id: chatId, text: String(text).slice(0, 4096) };
  if (replyToMessageId) {
    payload.reply_parameters = {
      message_id: replyToMessageId,
      allow_sending_without_reply: false
    };
  }
  return telegram("sendMessage", payload);
}

export async function sendVoice(chatId, voicePath, caption = "", replyToMessageId = null, options = {}) {
  const directory = path.resolve(options.directory || process.env.AIFRIEND_MEDIA_DIR || "/tmp/aifriend-media");
  const filename = path.basename(String(voicePath || ""));
  if (!filename || filename !== voicePath || !/\\\\.(ogg|mp3)$/i.test(filename)) {
    throw new Error("Voice path must be a local .ogg or .mp3 filename");
  }
  const filePath = path.resolve(directory, filename);
  if (!filePath.startsWith(directory + path.sep)) throw new Error("Voice path escapes the media directory");
  const bytes = await fs.readFile(filePath);
  if (!bytes.length || bytes.length > 50 * 1024 * 1024) throw new Error("Voice file is empty or exceeds Telegram's upload limit");

  const form = new FormData();
  form.append("chat_id", String(chatId));
  const mimeType = filename.toLowerCase().endsWith(".mp3") ? "audio/mpeg" : "audio/ogg";
  form.append("voice", new Blob([bytes], { type: mimeType }), filename);
  if (caption) form.append("caption", String(caption).slice(0, 1024));
  if (replyToMessageId) {
    form.append("reply_parameters", JSON.stringify({
      message_id: replyToMessageId,
      allow_sending_without_reply: false
    }));
  }
  const response = await fetch(`${API}/bot${getToken()}/sendVoice`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(60000)
  });
  return parseTelegramResponse(response, "sendVoice");
}
