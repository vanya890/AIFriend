import fs from "node:fs/promises";
import path from "node:path";

export const DEFAULT_CONTEXT_WINDOW = 500;
const MAX_PENDING = 10000;

function safeChatId(chatId) {
  const value = String(chatId);
  if (!/^-?\d+$/.test(value)) throw new Error("chat_id must be numeric");
  return value;
}

function emptyChat(chatId, limit) {
  return {
    schema_version: 1,
    chat_id: Number(chatId),
    window_size: limit,
    messages: [],
    pending: [],
    updated_at: null
  };
}

async function readChatFile(filePath, chatId, limit) {
  try {
    const parsed = JSON.parse(await fs.readFile(filePath, "utf8"));
    return {
      ...emptyChat(chatId, limit),
      ...parsed,
      messages: Array.isArray(parsed.messages) ? parsed.messages : [],
      pending: Array.isArray(parsed.pending) ? parsed.pending : []
    };
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return emptyChat(chatId, limit);
  }
}

/**
 * Append or revise one Telegram message in a per-chat rolling context window.
 * Pending events are kept separately so a burst of messages cannot evict an
 * unprocessed event from the ChatGPT inbox before it is handled.
 */
export async function appendChatContext(chatIdInput, entry, options = {}) {
  const chatId = safeChatId(chatIdInput);
  const directory = options.directory || process.env.AIFRIEND_CONTEXT_DIR;
  if (!directory) throw new Error("Missing AIFRIEND_CONTEXT_DIR");
  const limit = Number.isSafeInteger(options.limit) && options.limit > 0
    ? options.limit
    : DEFAULT_CONTEXT_WINDOW;
  const filePath = path.join(directory, `${chatId}.json`);
  await fs.mkdir(directory, { recursive: true });
  const chat = await readChatFile(filePath, chatId, limit);
  const normalized = {
    ...entry,
    chat_id: Number(chatId),
    event_id: entry.event_id || `telegram:${chatId}:${entry.message_id}`,
    recorded_at: entry.recorded_at || new Date().toISOString()
  };

  const existingIndex = chat.messages.findIndex(item => item.event_id === normalized.event_id);
  if (existingIndex >= 0) chat.messages[existingIndex] = normalized;
  else chat.messages.push(normalized);
  chat.messages = chat.messages.slice(-limit);
  chat.window_size = limit;

  if (options.pending) {
    const pendingIndex = chat.pending.findIndex(item => item.event_id === normalized.event_id);
    if (pendingIndex >= 0) chat.pending[pendingIndex] = normalized;
    else chat.pending.push(normalized);
    chat.pending = chat.pending.slice(-MAX_PENDING);
  } else {
    // A message can be reclassified as context-only (for example, a Telegram
    // automatic channel forward). Remove an earlier pending copy of that event.
    chat.pending = chat.pending.filter(item => item.event_id !== normalized.event_id);
  }

  chat.updated_at = new Date().toISOString();
  const temporary = `${filePath}.tmp`;
  await fs.writeFile(temporary, JSON.stringify(chat, null, 2) + "\n", "utf8");
  await fs.rename(temporary, filePath);
  return chat;
}

export async function pruneProcessedPending(directory, processedUpdateIds = []) {
  if (!directory) throw new Error("Missing AIFRIEND_CONTEXT_DIR");
  const processed = new Set(processedUpdateIds.map(Number));
  let removed = 0;
  let files = [];
  try {
    files = await fs.readdir(directory);
  } catch (error) {
    if (error.code === "ENOENT") return 0;
    throw error;
  }

  for (const name of files.filter(item => /^-?\d+\.json$/.test(item))) {
    const filePath = path.join(directory, name);
    const chat = JSON.parse(await fs.readFile(filePath, "utf8"));
    const pending = Array.isArray(chat.pending) ? chat.pending : [];
    const remaining = pending.filter(item =>
      !processed.has(Number(item.update_id)) &&
      item.type !== "discussion_post_link" &&
      item.status !== "context_only"
    );
    if (remaining.length === pending.length) continue;
    removed += pending.length - remaining.length;
    chat.pending = remaining;
    chat.updated_at = new Date().toISOString();
    const temporary = `${filePath}.tmp`;
    await fs.writeFile(temporary, JSON.stringify(chat, null, 2) + "\n", "utf8");
    await fs.rename(temporary, filePath);
  }
  return removed;
}

export async function readChatContext(chatIdInput, options = {}) {
  const chatId = safeChatId(chatIdInput);
  const directory = options.directory || process.env.AIFRIEND_CONTEXT_DIR;
  if (!directory) throw new Error("Missing AIFRIEND_CONTEXT_DIR");
  const requested = Number.isSafeInteger(options.limit) && options.limit > 0
    ? Math.min(options.limit, DEFAULT_CONTEXT_WINDOW)
    : DEFAULT_CONTEXT_WINDOW;
  const filePath = path.join(directory, `${chatId}.json`);
  const chat = await readChatFile(filePath, chatId, DEFAULT_CONTEXT_WINDOW);
  return {
    chat_id: Number(chatId),
    messages: chat.messages.slice(-requested),
    pending: chat.pending,
    window_size: chat.window_size || DEFAULT_CONTEXT_WINDOW
  };
}

export async function recordBotReply(chatId, message, options = {}) {
  return appendChatContext(chatId, {
    role: "assistant",
    source: "telegram_bot",
    message_id: message.message_id,
    text: message.text || "",
    content_type: message.content_type || "text",
    date: message.date,
    reply_to_message_id: message.reply_to_message?.message_id || null,
    status: "sent"
  }, options);
}

export function getMediaReference(message) {
  if (Array.isArray(message.photo) && message.photo.length) {
    const selected = [...message.photo].sort((a, b) =>
      (b.file_size || 0) - (a.file_size || 0) ||
      (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0)
    )[0];
    return {
      file_id: selected.file_id,
      file_unique_id: selected.file_unique_id || null,
      media_type: "photo",
      mime_type: "image/jpeg"
    };
  }
  for (const [field, kind] of [["video", "video"], ["video_note", "video_note"], ["animation", "animation"]]) {
    const item = message[field];
    if (item && item.file_id) return { file_id: item.file_id, file_unique_id: item.file_unique_id || null, media_type: kind, mime_type: item.mime_type || "video/mp4" };
  }
  for (const [field, kind, mime] of [["voice", "voice", "audio/ogg"], ["audio", "audio", "audio/mpeg"]]) {
    const item = message[field];
    if (item?.file_id) {
      return {
        file_id: item.file_id,
        file_unique_id: item.file_unique_id || null,
        media_type: kind,
        mime_type: item.mime_type || mime,
        duration: item.duration || null
      };
    }
  }
  const document = message.document;
  if (document && /^video\/(mp4|webm|quicktime|x-matroska)$/i.test(document.mime_type || "")) {
    return { file_id: document.file_id, file_unique_id: document.file_unique_id || null, media_type: "video_document", mime_type: document.mime_type };
  }
  if (document && /^image\/(jpeg|png|webp|gif)$/i.test(document.mime_type || "")) {
    return {
      file_id: document.file_id,
      file_unique_id: document.file_unique_id || null,
      media_type: "document",
      mime_type: document.mime_type
    };
  }
  if (document && /^audio\/(ogg|mpeg|mp4|wav|x-wav|flac|webm|aac|x-m4a)$/i.test(document.mime_type || "")) {
    return {
      file_id: document.file_id,
      file_unique_id: document.file_unique_id || null,
      media_type: "audio_document",
      mime_type: document.mime_type,
      duration: document.duration || null
    };
  }
  return null;
}

// Backward-compatible export for existing integrations and tests.
export const getImageReference = getMediaReference;
