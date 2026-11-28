import test from "node:test";
import assert from "node:assert/strict";
import {
  constantTimeEqual,
  classifyTelegramUpdate,
  resolveDiscussionThreadKey,
  memoryOwnerKey,
  sanitizeMemoryUpdate,
  trimConversationContext,
  selectGroqModel,
  audioFilename
} from "../cloudflare/worker.js";

test("webhook secret comparison rejects missing, mismatched and partial secrets", () => {
  assert.equal(constantTimeEqual("secret-token", "secret-token"), true);
  assert.equal(constantTimeEqual("secret-token", "secret-tokenx"), false);
  assert.equal(constantTimeEqual("secret-token", "secret"), false);
  assert.equal(constantTimeEqual("", ""), false);
  assert.equal(constantTimeEqual("secret-token", null), false);
});

test("classifies private text messages and audio messages without inventing text", () => {
  const update = {
    update_id: 501,
    message: {
      message_id: 17,
      date: 1795890000,
      chat: { id: 123, type: "private" },
      from: { id: 123, first_name: "Ivan", is_bot: false },
      text: "Привет"
    }
  };
  const event = classifyTelegramUpdate(update);
  assert.equal(event.kind, "message");
  assert.equal(event.chatId, "123");
  assert.equal(event.messageId, 17);
  assert.equal(event.updateId, 501);
  assert.equal(event.text, "Привет");
  assert.equal(event.media, null);

  const voice = classifyTelegramUpdate({
    update_id: 502,
    message: {
      message_id: 18,
      chat: { id: 123, type: "private" },
      from: { id: 123, is_bot: false },
      voice: { file_id: "voice-file", mime_type: "audio/ogg", duration: 4 }
    }
  });
  assert.equal(voice.text, "");
  assert.equal(voice.media.kind, "audio");
  assert.equal(voice.media.fileId, "voice-file");
});

test("ignores bots and anonymous sender-chat messages", () => {
  const bot = classifyTelegramUpdate({
    update_id: 503,
    message: {
      message_id: 1,
      chat: { id: 123, type: "private" },
      from: { id: 456, is_bot: true },
      text: "bot"
    }
  });
  assert.equal(bot.kind, "ignore");

  const anonymous = classifyTelegramUpdate({
    update_id: 504,
    message: {
      message_id: 2,
      chat: { id: -1001, type: "supergroup" },
      sender_chat: { id: -1001 },
      text: "anonymous"
    }
  });
  assert.equal(anonymous.kind, "ignore");
});

test("links discussion comments only to known channel-forward roots or their replies", () => {
  const links = new Map([
    ["discussion:-1001:10", "channel:-1002:77"],
    ["discussion:-1001:11", "channel:-1002:77"]
  ]);
  assert.equal(resolveDiscussionThreadKey({
    chatId: "-1001",
    messageId: 12,
    replyToMessageId: 11,
    messageThreadId: null
  }, links), "channel:-1002:77");
  assert.equal(resolveDiscussionThreadKey({
    chatId: "-1001",
    messageId: 13,
    replyToMessageId: null,
    messageThreadId: 99
  }, links), null);
});

test("isolates group memory by participant, while private chat memory is scoped to the chat", () => {
  assert.equal(memoryOwnerKey({ chatType: "private", chatId: "123", senderId: "123" }), "private:123");
  assert.equal(memoryOwnerKey({ chatType: "supergroup", chatId: "-1001", senderId: "42" }), "user:42");
  assert.equal(memoryOwnerKey({ chatType: "supergroup", chatId: "-1001", senderId: null }), null);
});

test("filters credentials and sensitive identifiers from long-term memory", () => {
  const result = sanitizeMemoryUpdate({
    summary: "Предпочитает краткие ответы. Паспортные данные 123456.",
    facts: [
      { key: "style", value: "Краткие и конкретные ответы" },
      { key: "token", value: "my API token secret" },
      { key: "address", value: "Домашний адрес: улица ..." },
      { key: "goal", value: "Изучает робототехнику" }
    ]
  });
  assert.equal(result.facts.length, 2);
  assert.deepEqual(result.facts.map(item => item.key), ["style", "goal"]);
  assert.doesNotMatch(result.summary, /паспорт|123456/iu);
});

test("bounds rolling context and applies separate Groq text and vision routes", () => {
  const messages = Array.from({ length: 60 }, (_, i) => ({ role: "user", content: String(i) }));
  assert.equal(trimConversationContext(messages, 12).length, 12);
  assert.equal(trimConversationContext(messages, 12)[0].content, "48");
  assert.equal(selectGroqModel({ hasImage: false }), "openai/gpt-oss-120b");
  assert.equal(selectGroqModel({ hasImage: true }), "qwen/qwen3.8-27b");
});

test("maps Telegram audio MIME types to recognizable transcription filenames", () => {
  assert.equal(audioFilename("audio/ogg"), "voice.ogg");
  assert.equal(audioFilename("audio/mpeg"), "voice.mp3");
  assert.equal(audioFilename("audio/mp4"), "voice.m4a");
  assert.equal(audioFilename("audio/wav"), "voice.wav");
  assert.equal(audioFilename("audio/flac"), "voice.flac");
  assert.equal(audioFilename("audio/webm"), "voice.webm");
  assert.equal(audioFilename("application/octet-stream"), null);
});
