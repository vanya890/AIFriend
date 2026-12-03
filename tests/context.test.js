import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { appendChatContext, getImageReference, pruneProcessedPending, readChatContext, recordBotReply } from "../src/context.js";

test("retains a 500-message buffer for rolling Summary consolidation", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "aifriend-context-"));
  try {
    for (let i = 1; i <= 501; i++) {
      await appendChatContext(123, {
        message_id: i,
        text: `message ${i}`,
        role: "user"
      }, { directory });
    }
    const chat = JSON.parse(await fs.readFile(path.join(directory, "123.json"), "utf8"));
    assert.equal(chat.messages.length, 500);
    assert.equal(chat.messages[0].message_id, 2);
    assert.equal(chat.messages.at(-1).message_id, 501);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("isolates chat windows and deduplicates Telegram message revisions", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "aifriend-context-"));
  try {
    await appendChatContext(100, { message_id: 1, text: "old", event_id: "telegram:100:1" }, { directory });
    await appendChatContext(100, { message_id: 1, text: "edited", event_id: "telegram:100:1" }, { directory });
    await appendChatContext(200, { message_id: 1, text: "other chat" }, { directory });
    const first = JSON.parse(await fs.readFile(path.join(directory, "100.json"), "utf8"));
    const second = JSON.parse(await fs.readFile(path.join(directory, "200.json"), "utf8"));
    assert.equal(first.messages.length, 1);
    assert.equal(first.messages[0].text, "edited");
    assert.equal(second.messages[0].text, "other chat");
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("keeps pending events separately from the rolling context window", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "aifriend-context-"));
  try {
    for (let i = 1; i <= 52; i++) {
      await appendChatContext(123, { message_id: i, text: String(i) }, { directory, limit: 50, pending: i === 1 });
    }
    const chat = JSON.parse(await fs.readFile(path.join(directory, "123.json"), "utf8"));
    assert.equal(chat.messages.length, 50);
    assert.equal(chat.pending.length, 1);
    assert.equal(chat.pending[0].message_id, 1);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("reclassifying an event as context-only removes its stale pending copy", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "aifriend-context-"));
  try {
    const event = {
      update_id: 410,
      message_id: 1316,
      event_id: "telegram:-1003167126457:1316",
      text: "channel post forward",
      type: "discussion_message"
    };
    await appendChatContext(-1003167126457, event, { directory, pending: true });
    await appendChatContext(-1003167126457, {
      ...event,
      type: "discussion_post_link",
      status: "context_only"
    }, { directory, pending: false });
    const chat = JSON.parse(await fs.readFile(path.join(directory, "-1003167126457.json"), "utf8"));
    assert.equal(chat.messages.length, 1);
    assert.equal(chat.messages[0].type, "discussion_post_link");
    assert.equal(chat.pending.length, 0);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("records bot replies as assistant messages", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "aifriend-context-"));
  try {
    await recordBotReply(123, { message_id: 9, text: "hello", date: 1795450000 }, { directory });
    const chat = JSON.parse(await fs.readFile(path.join(directory, "123.json"), "utf8"));
    assert.equal(chat.messages[0].role, "assistant");
    assert.equal(chat.messages[0].text, "hello");
    assert.equal(chat.messages[0].status, "sent");
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("extracts reusable Telegram file IDs without constructing download URLs", () => {
  assert.deepEqual(getImageReference({ photo: [{ file_id: "small", file_unique_id: "s", file_size: 100 }, { file_id: "large", file_unique_id: "l", file_size: 900 }] }), {
    file_id: "large",
    file_unique_id: "l",
    media_type: "photo",
    mime_type: "image/jpeg"
  });
  assert.equal(getImageReference({ document: { file_id: "pdf", mime_type: "application/pdf" } }), null);
});

test("reads a requested number of most recent messages, capped at 500", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "aifriend-context-"));
  try {
    for (let i = 1; i <= 550; i++) {
      await appendChatContext(321, { message_id: i, text: String(i) }, { directory });
    }
    const recent = await readChatContext(321, { directory, limit: 7 });
    assert.equal(recent.messages.length, 7);
    assert.equal(recent.messages[0].message_id, 544);
    assert.equal(recent.messages.at(-1).message_id, 550);
    const capped = await readChatContext(321, { directory, limit: 1000 });
    assert.equal(capped.messages.length, 500);
    assert.equal(capped.messages[0].message_id, 51);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("prunes only acknowledged events from the pending queue", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "aifriend-context-"));
  try {
    for (let i = 1; i <= 3; i++) {
      await appendChatContext(555, {
        update_id: i,
        message_id: i,
        text: String(i),
        type: i === 2 ? "discussion_post_link" : "discussion_message",
        status: i === 2 ? "context_only" : "pending"
      }, { directory, pending: true });
    }
    const removed = await pruneProcessedPending(directory, [1]);
    const chat = JSON.parse(await fs.readFile(path.join(directory, "555.json"), "utf8"));
    assert.equal(removed, 2);
    assert.deepEqual(chat.pending.map(item => item.update_id), [3]);
    assert.equal(chat.messages.length, 3);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});


test("an edited pending comment replaces the prior revision without creating a duplicate event", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "aifriend-context-"));
  try {
    await appendChatContext(777, {
      update_id: 100,
      message_id: 25,
      text: "first version",
      event_id: "telegram:777:25"
    }, { directory, pending: true });
    await appendChatContext(777, {
      update_id: 101,
      message_id: 25,
      text: "corrected version",
      edited: true,
      event_id: "telegram:777:25"
    }, { directory, pending: true });

    const chat = JSON.parse(await fs.readFile(path.join(directory, "777.json"), "utf8"));
    assert.equal(chat.messages.length, 1);
    assert.equal(chat.messages[0].text, "corrected version");
    assert.equal(chat.pending.length, 1);
    assert.equal(chat.pending[0].update_id, 101);
    assert.equal(chat.pending[0].edited, true);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
