import fs from "node:fs/promises";
import path from "node:path";

const MAX_FACTS = 60;
const MAX_SUMMARY_CHARS = 1400;
const MAX_FACT_VALUE_CHARS = 360;
const CONSOLIDATE_AFTER_MESSAGES = 20;
const EXPLICIT_MEMORY_REQUEST = /(?:запомни|запиши\s+(?:это\s+)?в\s+памят|не\s+забывай|сохрани\s+(?:это|информац)|remember\s+this|don't\s+forget)/iu;
const SENSITIVE_MEMORY = /(?:парол|password|api[\s_-]*key|токен|token|секрет|secret|seed[\s_-]*phrase|recovery\s+code|номер\s+карты|bank\s+card|диагноз|болезн|медицин|здоровь|health|religion|религи|политическ|political|sexuality|сексуальн|criminal\s+history|судимост)/iu;

function safeChatId(value) {
  const number = Number(value);
  return Number.isSafeInteger(number) ? String(number) : null;
}

export function longTermMemoryKey(event) {
  const chatId = safeChatId(event?.chat_id);
  if (!chatId) return null;
  if (event.type === "private_message") return `private-${chatId}`;
  if (event.type === "discussion_message") {
    const senderId = safeChatId(event?.sender?.user_id);
    if (!senderId || Number(senderId) <= 0) return null;
    return `discussion-${chatId}-user-${senderId}`;
  }
  return null;
}

export function emptyLongTermMemory(event = {}) {
  return {
    schema_version: 1,
    scope: event.type === "discussion_message" ? "discussion_user" : "private_chat",
    summary: "",
    facts: [],
    last_consolidated_update_id: null,
    updated_at: null
  };
}

export async function loadLongTermMemory(event, options = {}) {
  const directory = options.directory || process.env.AIFRIEND_MEMORY_DIR;
  const key = longTermMemoryKey(event);
  if (!directory || !key) return emptyLongTermMemory(event);
  const filename = path.join(directory, key + ".json");
  try {
    const parsed = JSON.parse(await fs.readFile(filename, "utf8"));
    return {
      ...emptyLongTermMemory(event),
      ...parsed,
      facts: Array.isArray(parsed.facts) ? parsed.facts.slice(-MAX_FACTS) : []
    };
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return emptyLongTermMemory(event);
  }
}

export async function saveLongTermMemory(event, memory, options = {}) {
  const directory = options.directory || process.env.AIFRIEND_MEMORY_DIR;
  const key = longTermMemoryKey(event);
  if (!directory || !key) return null;
  await fs.mkdir(directory, { recursive: true });
  const filename = path.join(directory, key + ".json");
  const temporary = filename + "." + process.pid + ".tmp";
  await fs.writeFile(temporary, JSON.stringify(memory, null, 2) + "\n", {
    encoding: "utf8",
    flag: "wx"
  });
  await fs.rename(temporary, filename);
  return filename;
}

export function formatLongTermMemory(memory) {
  if (!memory || (!memory.summary && !memory.facts?.length)) return "";
  const parts = ["\n\nДОЛГОВРЕМЕННАЯ ПАМЯТЬ О СОБЕСЕДНИКЕ (используй как контекст, перепроверяй изменяемые сведения):"];
  if (memory.summary) parts.push("Краткое резюме: " + memory.summary.slice(0, MAX_SUMMARY_CHARS));
  if (memory.facts?.length) {
    parts.push("Устойчивые факты и предпочтения:\n" + memory.facts
      .slice(-MAX_FACTS)
      .map(fact => `- ${String(fact.key || "факт")}: ${String(fact.value || "").slice(0, MAX_FACT_VALUE_CHARS)}`)
      .join("\n"));
  }
  parts.push("Не объявляй предположения фактами. Если сведения противоречат текущим словам собеседника, доверяй текущим словам.");
  return parts.join("\n");
}

function belongsToMemoryOwner(entry, event, ownerMessageIds = null) {
  if (event.type === "private_message") return entry.role === "user" || entry.role === "assistant";
  const senderId = Number(event?.sender?.user_id);
  if (!Number.isSafeInteger(senderId) || senderId <= 0) return false;
  if (entry.role === "user") return Number(entry.sender?.user_id) === senderId;
  if (entry.role === "assistant") {
    return ownerMessageIds instanceof Set &&
      ownerMessageIds.has(Number(entry.reply_to_message_id));
  }
  return false;
}

export function shouldConsolidateLongTermMemory(event, context, memory) {
  if (EXPLICIT_MEMORY_REQUEST.test(String(event?.text || event?.audio_transcript || ""))) return true;
  const lastId = Number(memory?.last_consolidated_update_id) || 0;
  const ownerMessages = (Array.isArray(context?.messages) ? context.messages : [])
    .filter(entry => entry.role === "user" &&
      belongsToMemoryOwner(entry, event) &&
      Number(entry.update_id) > lastId);
  return ownerMessages.length >= CONSOLIDATE_AFTER_MESSAGES;
}

export function buildMemoryConsolidationMessages(event, context, memory) {
  const sourceMessages = Array.isArray(context?.messages) ? context.messages : [];
  const ownerMessageIds = new Set(sourceMessages
    .filter(entry => entry.role === "user" && belongsToMemoryOwner(entry, event))
    .map(entry => Number(entry.message_id))
    .filter(Number.isSafeInteger));
  const messages = sourceMessages
    .filter(entry => belongsToMemoryOwner(entry, event, ownerMessageIds))
    .slice(-40)
    .map(entry => ({
      role: entry.role === "assistant" ? "assistant" : "user",
      content: String(entry.text || entry.audio_transcript || "")
        .slice(0, 1200)
    }))
    .filter(entry => entry.content);
  return [
    {
      role: "system",
      content: [
        "Ты ведёшь аккуратную долговременную память для Telegram-персонажа Layla.",
        "Верни только корректный JSON без Markdown: {\"summary\":\"...\",\"facts\":[{\"key\":\"...\",\"value\":\"...\"}]}",
        "Сохраняй только явно сообщённые самим собеседником устойчивые факты, предпочтения, проекты, цели и важные договорённости.",
        "Не делай выводов по косвенным признакам, не сохраняй временные мелочи, чужие сведения и содержимое цитат/пересылок как факты о собеседнике.",
        "Никогда не сохраняй пароли, API-ключи, токены, секреты, данные доступа, медицинские сведения, религию, политические взгляды, сексуальную жизнь или другие чувствительные персональные данные.",
        "Обновляй существующие факты, не дублируй их. Ключи делай короткими и стабильными. Summary максимум 1200 символов, facts максимум 60.",
        "Если новой полезной информации нет, верни прежние summary и facts без выдумок."
      ].join("\n")
    },
    {
      role: "user",
      content: JSON.stringify({
        existing_memory: {
          summary: memory?.summary || "",
          facts: Array.isArray(memory?.facts) ? memory.facts : []
        },
        current_event: {
          text: event?.text || event?.audio_transcript || "",
          update_id: event?.update_id || null
        },
        recent_owner_conversation: messages
      })
    }
  ];
}

function safeFact(value) {
  return typeof value === "string" && value.trim() &&
    value.length <= MAX_FACT_VALUE_CHARS && !SENSITIVE_MEMORY.test(value)
    ? value.trim()
    : null;
}

function safeKey(value) {
  if (typeof value !== "string") return null;
  const key = value.trim().toLowerCase().replace(/\s+/gu, "-");
  if (!key || key.length > 60 || SENSITIVE_MEMORY.test(key) ||
      !/^[\p{L}\p{N}_-]+$/u.test(key)) return null;
  return key;
}

export function mergeLongTermMemory(memory, update, event) {
  const source = update && typeof update === "object" ? update : {};
  const next = {
    ...emptyLongTermMemory(event),
    ...(memory || {})
  };
  if (typeof source.summary === "string" && !SENSITIVE_MEMORY.test(source.summary)) {
    next.summary = source.summary.trim().slice(0, MAX_SUMMARY_CHARS);
  }
  const facts = new Map((Array.isArray(next.facts) ? next.facts : [])
    .map(fact => [fact.key, fact]));
  for (const candidate of Array.isArray(source.facts) ? source.facts : []) {
    const key = safeKey(candidate?.key);
    const value = safeFact(candidate?.value);
    if (!key || !value) continue;
    facts.set(key, {
      key,
      value,
      source_event_id: event?.event_id || null,
      last_seen_at: new Date().toISOString()
    });
  }
  next.facts = [...facts.values()].slice(-MAX_FACTS);
  next.last_consolidated_update_id = Number.isSafeInteger(Number(event?.update_id))
    ? Number(event.update_id)
    : next.last_consolidated_update_id;
  next.updated_at = new Date().toISOString();
  return next;
}

export function parseMemoryUpdate(text) {
  const raw = String(text || "").trim();
  try {
    return JSON.parse(raw);
  } catch {
    const match = raw.match(/\{[\s\S]*\}/u);
    if (!match) return null;
    try { return JSON.parse(match[0]); } catch { return null; }
  }
}
