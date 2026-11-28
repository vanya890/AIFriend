import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

test("replays a processed anonymous discussion update idempotently", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "aifriend-replay-"));
  const previous = {
    STATE_PATH: process.env.STATE_PATH,
    AIFRIEND_CONTEXT_DIR: process.env.AIFRIEND_CONTEXT_DIR,
    AIFRIEND_RAW_UPDATE_DIR: process.env.AIFRIEND_RAW_UPDATE_DIR
  };
  const chatId = -1003167126457;
  const channelId = -1002025597419;
  const statePath = path.join(root, "public", "state.json");
  const contextDir = path.join(root, "private", "chats");
  const rawDir = path.join(root, "private", "raw-updates");

  try {
    await fs.mkdir(path.dirname(statePath), { recursive: true });
    process.env.STATE_PATH = statePath;
    process.env.AIFRIEND_CONTEXT_DIR = contextDir;
    process.env.AIFRIEND_RAW_UPDATE_DIR = rawDir;

    await fs.writeFile(statePath, JSON.stringify({
      schema_version: 1,
      offset: 43,
      channels: {},
      posts: {},
      discussions: {
        [String(chatId)]: {
          title: "Discussion",
          message_links: {
            "1316": {
              channel_id: channelId,
              channel_post_id: 2727,
              discussion_chat_id: chatId,
              discussion_root_id: 1316,
              post_key: channelId + ":2727"
            }
          }
        }
      },
      private_chats: {},
      inbox: [],
      memory: { summary: "", facts: [], updated_at: null },
      processed_updates: [42]
    }, null, 2));

    const { collectOnce } = await import("../src/index.js?archived-replay-test");
    const update = {
      update_id: 42,
      message: {
        message_id: 1320,
        from: { id: 136817688, is_bot: true, username: "Channel_Bot" },
        sender_chat: {
          id: channelId,
          title: "Channel",
          username: "channel_name",
          type: "channel"
        },
        chat: { id: chatId, title: "Discussion", type: "supergroup" },
        date: 1795879335,
        message_thread_id: 1316,
        text: "Тест 6"
      }
    };

    const first = await collectOnce({
      updatesOverride: [update],
      replayProcessedIds: [42]
    });
    assert.equal(first.received_updates, 1);
    assert.equal(first.linked_discussion_messages, 1);

    const chatPath = path.join(contextDir, chatId + ".json");
    const afterFirst = JSON.parse(await fs.readFile(chatPath, "utf8"));
    assert.equal(afterFirst.messages.length, 1);
    assert.equal(afterFirst.pending.length, 1);
    assert.equal(afterFirst.messages[0].text, "Тест 6");
    assert.equal(afterFirst.messages[0].sender.user_id, null);
    assert.equal(afterFirst.messages[0].sender.sender_chat.id, channelId);
    assert.equal(afterFirst.messages[0].channel_thread.channel_post_id, 2727);

    await collectOnce({
      updatesOverride: [update],
      replayProcessedIds: [42]
    });
    const afterSecond = JSON.parse(await fs.readFile(chatPath, "utf8"));
    assert.equal(afterSecond.messages.length, 1);
    assert.equal(afterSecond.pending.length, 1);

    const state = JSON.parse(await fs.readFile(statePath, "utf8"));
    assert.equal(state.offset, 43);
    assert.deepEqual(state.processed_updates, [42]);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await fs.rm(root, { recursive: true, force: true });
  }
});


test("marks newly collected user messages as eligible for Groq automation", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "aifriend-groq-eligible-"));
  const previous = {
    STATE_PATH: process.env.STATE_PATH,
    AIFRIEND_CONTEXT_DIR: process.env.AIFRIEND_CONTEXT_DIR,
    AIFRIEND_RAW_UPDATE_DIR: process.env.AIFRIEND_RAW_UPDATE_DIR
  };
  const chatId = 518492624;
  try {
    process.env.STATE_PATH = path.join(root, "public", "state.json");
    process.env.AIFRIEND_CONTEXT_DIR = path.join(root, "private", "chats");
    process.env.AIFRIEND_RAW_UPDATE_DIR = path.join(root, "private", "raw-updates");

    const { collectOnce } = await import("../src/index.js?groq-eligibility-test");
    await collectOnce({
      updatesOverride: [{
        update_id: 7001,
        message: {
          message_id: 99,
          from: { id: 12345, is_bot: false, first_name: "Tester" },
          chat: { id: chatId, type: "private" },
          date: 1795879335,
          text: "Свежий тест Groq"
        }
      }]
    });

    const chatPath = path.join(process.env.AIFRIEND_CONTEXT_DIR, chatId + ".json");
    const context = JSON.parse(await fs.readFile(chatPath, "utf8"));
    assert.equal(context.pending.length, 1);
    assert.equal(context.pending[0].text, "Свежий тест Groq");
    assert.equal(context.pending[0].groq_eligible, true);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await fs.rm(root, { recursive: true, force: true });
  }
});
