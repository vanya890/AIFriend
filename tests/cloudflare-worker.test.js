import test from "node:test";
import assert from "node:assert/strict";
import {
  constantTimeEqual,
  classifyTelegramUpdate,
  classifyAuxiliaryUpdate,
  getTelegramUpdateType,
  getUpdateRouteKey,
  TELEGRAM_ALLOWED_UPDATES,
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
  assert.match(voice.text, /аудиосообщение/u);
  assert.equal(voice.media.kind, "audio");
  assert.equal(voice.media.fileId, "voice-file");
});

test("keeps bot-authored and anonymous sender-chat messages classifiable", () => {
  const bot = classifyTelegramUpdate({
    update_id: 503,
    message: {
      message_id: 1,
      chat: { id: 123, type: "private" },
      from: { id: 456, is_bot: true },
      text: "bot"
    }
  });
  assert.equal(bot.kind, "message");
  assert.equal(bot.senderIsBot, true);

  const anonymous = classifyTelegramUpdate({
    update_id: 504,
    message: {
      message_id: 2,
      chat: { id: -1001, type: "supergroup" },
      sender_chat: { id: -1001 },
      text: "anonymous"
    }
  });
  assert.equal(anonymous.kind, "discussion_candidate");
  assert.equal(anonymous.senderChatId, "-1001");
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


test("subscribes to every current Telegram Bot API update category", () => {
  for (const type of [
    "channel_post", "edited_channel_post", "business_message", "edited_business_message",
    "guest_message", "message_reaction", "message_reaction_count", "callback_query",
    "inline_query", "widget_query", "shared_widget_query", "chat_member", "my_chat_member",
    "chat_join_request", "chat_boost", "removed_chat_boost", "shipping_query",
    "pre_checkout_query", "poll", "poll_answer", "subscription"
  ]) {
    assert.ok(TELEGRAM_ALLOWED_UPDATES.includes(type), "missing " + type);
  }
  assert.equal(getTelegramUpdateType({ update_id: 1, edited_channel_post: {} }), "edited_channel_post");
});

test("classifies new channel posts as answerable channel events", () => {
  const event = classifyTelegramUpdate({
    update_id: 601,
    channel_post: {
      message_id: 42,
      chat: { id: -100200, type: "channel", title: "Новости" },
      date: 1795900000,
      text: "Новая публикация"
    }
  });
  assert.equal(event.kind, "message");
  assert.equal(event.role, "channel");
  assert.equal(event.isChannelPost, true);
  assert.equal(event.threadKey, "channel:-100200");
  assert.equal(event.replyToMessageId, null);
  assert.equal(event.text, "Новая публикация");
});

test("classifies edited channel posts and preserves the stable message identity", () => {
  const event = classifyTelegramUpdate({
    update_id: 602,
    edited_channel_post: {
      message_id: 42,
      chat: { id: -100200, type: "channel", title: "Новости" },
      edit_date: 1795900100,
      text: "Исправленная публикация"
    }
  });
  assert.equal(event.updateType, "edited_channel_post");
  assert.equal(event.isEdited, true);
  assert.equal(event.messageId, 42);
  assert.equal(event.role, "channel");
});

test("routes auxiliary Telegram events even when they have no ordinary message chat", () => {
  assert.equal(getUpdateRouteKey({
    update_id: 603,
    inline_query: { id: "inline", from: { id: 12345 }, query: "test" }
  }), "user:12345");
  assert.equal(getUpdateRouteKey({
    update_id: 604,
    poll: { id: "poll-123", question: "Question", options: [] }
  }), "poll:poll-123");
});

test("turns reactions and callback presses into contextual events", () => {
  const reaction = classifyAuxiliaryUpdate({
    update_id: 605,
    message_reaction: {
      chat: { id: -100300, type: "supergroup" },
      message_id: 88,
      user: { id: 501, first_name: "Tester" },
      new_reaction: [{ type: { type: "emoji", emoji: "👍" } }]
    }
  });
  assert.equal(reaction.kind, "message");
  assert.equal(reaction.isAuxiliaryEvent, true);
  assert.equal(reaction.replyToMessageId, 88);
  assert.match(reaction.text, /👍/u);

  const callback = classifyAuxiliaryUpdate({
    update_id: 606,
    callback_query: {
      id: "callback-1",
      from: { id: 501, first_name: "Tester" },
      data: "confirm",
      message: {
        message_id: 89,
        chat: { id: -100300, type: "supergroup" }
      }
    }
  });
  assert.equal(callback.kind, "message");
  assert.equal(callback.replyToMessageId, 89);
  assert.match(callback.text, /confirm/u);
});

test("keeps ordinary unlinked group messages eligible for processing", () => {
  const event = classifyTelegramUpdate({
    update_id: 607,
    message: {
      message_id: 90,
      chat: { id: -100400, type: "supergroup", title: "Общий чат" },
      from: { id: 501, first_name: "Tester" },
      text: "Сообщение без упоминания бота"
    }
  });
  assert.equal(event.kind, "discussion_candidate");
  assert.equal(event.threadKey, "group:-100400:main");
  assert.equal(event.text, "Сообщение без упоминания бота");
});

test("converts Telegram service messages without text into explicit event descriptions", () => {
  const event = classifyTelegramUpdate({
    update_id: 608,
    message: {
      message_id: 91,
      chat: { id: -100400, type: "supergroup" },
      from: { id: 501, first_name: "Tester" },
      new_chat_members: [{ id: 502, first_name: "New member" }]
    }
  });
  assert.match(event.text, /New member/u);
});
