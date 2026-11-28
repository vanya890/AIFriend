import test from "node:test";
import assert from "node:assert/strict";
import { validateCommand } from "../src/commands.js";

test("validates and normalizes a private send_message command", () => {
  assert.deepEqual(validateCommand("tg-123", {
    action: "send_message",
    chat_id: "-100123",
    text: "hello",
    reply_to_message_id: "9"
  }), {
    action: "send_message",
    chat_id: -100123,
    text: "hello",
    reply_to_message_id: 9
  });
});

test("rejects invalid command IDs and unsupported actions", () => {
  assert.throws(() => validateCommand("../secret", {
    action: "send_message", chat_id: 1, text: "hello"
  }), /command ID/);
  assert.throws(() => validateCommand("tg-1", {
    action: "delete_everything", chat_id: 1, text: "hello"
  }), /Unsupported/);
});

test("rejects malformed or oversized Telegram payloads", () => {
  assert.throws(() => validateCommand("tg-1", null), /JSON object/);
  assert.throws(() => validateCommand("tg-1", {
    action: "send_message", chat_id: "NaN", text: "hello"
  }), /chat_id/);
  assert.throws(() => validateCommand("tg-1", {
    action: "send_message", chat_id: 1, text: " "
  }), /text/);
  assert.throws(() => validateCommand("tg-1", {
    action: "send_message", chat_id: 1, text: "x".repeat(4097)
  }), /text/);
  assert.throws(() => validateCommand("tg-1", {
    action: "send_message", chat_id: 1, text: "hello", reply_to_message_id: 0
  }), /reply_to_message_id/);
});

test("validates OGG and MP3 voice reply commands without allowing path traversal", () => {
  for (const voicePath of ["layla-tg-124.ogg", "layla-tg-125.mp3"]) {
    assert.deepEqual(validateCommand("tg-voice", {
      action: "send_voice",
      chat_id: 123,
      voice_path: voicePath,
      caption: "Голосовой ответ",
      reply_to_message_id: 77
    }), {
      action: "send_voice",
      chat_id: 123,
      voice_path: voicePath,
      caption: "Голосовой ответ",
      reply_to_message_id: 77
    });
  }
  for (const voicePath of ["../layla.mp3", "folder/layla.ogg", "layla.wav", "C:\\\\temp\\\\x.mp3"]) {
    assert.throws(() => validateCommand("tg-voice", {
      action: "send_voice",
      chat_id: 123,
      voice_path: voicePath
    }), /voice_path/);
  }
});
