import test from "node:test";
import assert from "node:assert/strict";
import { extractMessageContent, summarizeUpdateContent, isIncomingMessage } from "../src/message-content.js";

test("preserves a Telegram text message exactly", () => {
  assert.deepEqual(extractMessageContent({ text: "тест коммент", entities: [{ type: "bold", offset: 0, length: 4 }] }), {
    content_type: "text",
    text: "тест коммент",
    text_source: "text",
    entities: [{ type: "bold", offset: 0, length: 4 }]
  });
});

test("preserves a media caption and identifies its media type", () => {
  assert.deepEqual(extractMessageContent({
    photo: [{ file_id: "private-file-id" }],
    caption: "подпись к фото",
    caption_entities: [{ type: "italic", offset: 0, length: 7 }]
  }), {
    content_type: "photo",
    text: "подпись к фото",
    text_source: "caption",
    entities: [{ type: "italic", offset: 0, length: 7 }]
  });
});

test("does not fabricate text for media or service messages", () => {
  assert.deepEqual(extractMessageContent({ voice: { file_id: "private" } }), {
    content_type: "voice",
    text: null,
    text_source: null
  });
  assert.deepEqual(extractMessageContent({ new_chat_members: [{ id: 1 }] }), {
    content_type: "new_chat_members",
    text: null,
    text_source: null
  });
});

test("summarizes update diagnostics without exposing message bodies or chat identifiers", () => {
  const result = summarizeUpdateContent([
    { update_id: 1, message: { chat: { id: -100 }, text: "secret comment" } },
    { update_id: 2, edited_message: { chat: { id: -100 }, photo: [{}] } },
    { update_id: 3, channel_post: { chat: { id: -200 }, caption: "channel caption" } }
  ]);
  assert.deepEqual(result, {
    update_types: { message: 1, edited_message: 1, channel_post: 1 },
    message_content_types: { text: 1, photo: 1, caption: 1 },
    messages_with_text: 1,
    messages_with_caption: 1,
    messages_without_body: 1
  });
  assert.equal(JSON.stringify(result).includes("secret comment"), false);
  assert.equal(JSON.stringify(result).includes("-100"), false);
});

test("accepts anonymous channel-authored messages in discussion threads", () => {
  assert.equal(isIncomingMessage({
    from: { id: 136817688, is_bot: true, username: "Channel_Bot" },
    sender_chat: { id: -1002025597419, type: "channel", title: "Test channel" },
    chat: { id: -1003167126457, type: "supergroup" },
    message_thread_id: 1316,
    text: "Тест 7"
  }), true);
});

test("accepts channel-authored discussion messages when Telegram omits thread metadata", () => {
  assert.equal(isIncomingMessage({
    from: { id: 136817688, is_bot: true, username: "Channel_Bot" },
    sender_chat: { id: -1002025597419, type: "channel", title: "Test channel" },
    chat: { id: -1003167126457, type: "supergroup" },
    photo: [{ file_id: "private-file-id" }],
    caption: "Тест 10"
  }), true);
});

test("continues filtering ordinary bot messages", () => {
  assert.equal(isIncomingMessage({
    from: { id: 123, is_bot: true },
    chat: { id: -1003167126457, type: "supergroup" },
    message_thread_id: 1316,
    text: "bot noise"
  }), false);
});

test("does not accept bot messages outside discussion threads as user input", () => {
  assert.equal(isIncomingMessage({
    from: { id: 123, is_bot: true },
    sender_chat: { id: -1002025597419, type: "channel" },
    chat: { id: 518492624, type: "private" },
    text: "private bot message"
  }), false);
});
