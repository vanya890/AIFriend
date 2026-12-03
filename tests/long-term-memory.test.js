import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  longTermMemoryKey,
  loadLongTermMemory,
  saveLongTermMemory,
  shouldConsolidateLongTermMemory,
  mergeLongTermMemory,
  buildMemoryConsolidationMessages,
  selectRelevantMemoryFacts,
  isExplicitMemoryClear
} from "../src/long-term-memory.js";

test("isolates direct-message memory and group memory by Telegram user ID", () => {
  assert.equal(longTermMemoryKey({ chat_id: 100, type: "private_message" }), "user-100");
  assert.equal(longTermMemoryKey({ chat_id: 100, type: "private_message", sender: { user_id: 42 } }), "user-42");
  assert.equal(longTermMemoryKey({ chat_id: 200, type: "private_message", sender: { user_id: 42 } }), "user-42");
  assert.equal(longTermMemoryKey({
    chat_id: -100200,
    type: "discussion_message",
    sender: { user_id: 42 }
  }), "user-42");
  assert.equal(longTermMemoryKey({
    chat_id: -100200,
    type: "discussion_message",
    sender: { sender_chat: { id: -100200 } }
  }), null);
});

test("merges legacy per-chat memory into one Telegram-user profile", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "aifriend-memory-"));
  try {
    await fs.writeFile(path.join(directory, "private-42.json"), JSON.stringify({
      summary: "Предпочитает русский язык.",
      facts: [{ key: "language", value: "Русский" }],
      last_consolidated_update_id: 10
    }));
    await fs.writeFile(path.join(directory, "discussion--100200-user-42.json"), JSON.stringify({
      summary: "Работает над робототехническим проектом.",
      facts: [{ key: "robotics", value: "Разрабатывает робота" }],
      last_consolidated_update_id: 20
    }));
    const event = {
      chat_id: -100200,
      type: "discussion_message",
      sender: { user_id: 42 }
    };
    const merged = await loadLongTermMemory(event, { directory });
    assert.match(merged.summary, /русский язык/u);
    assert.match(merged.summary, /робототехническим проектом/u);
    assert.deepEqual(merged.facts.map(item => item.key).sort(), ["language", "robotics"]);
    const stored = JSON.parse(await fs.readFile(path.join(directory, "user-42.json"), "utf8"));
    assert.deepEqual(stored.facts.map(item => item.key).sort(), ["language", "robotics"]);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("persists durable memory in a private per-user file", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "aifriend-memory-"));
  try {
    const event = { chat_id: 100, type: "private_message" };
    const memory = {
      schema_version: 1,
      scope: "private_chat",
      summary: "Предпочитает русский язык.",
      facts: [{ key: "language", value: "Русский" }]
    };
    await saveLongTermMemory(event, memory, { directory });
    const loaded = await loadLongTermMemory(event, { directory });
    assert.equal(loaded.summary, memory.summary);
    assert.deepEqual(loaded.facts, memory.facts);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("consolidates after twenty new user messages or an explicit remember request", () => {
  const event = { update_id: 120, chat_id: 100, type: "private_message", text: "Последнее сообщение" };
  const context = {
    messages: Array.from({ length: 20 }, (_, index) => ({
      role: "user", update_id: 101 + index, text: "Факт " + index
    }))
  };
  assert.equal(shouldConsolidateLongTermMemory(event, context, {
    last_consolidated_update_id: 100
  }), true);
  assert.equal(shouldConsolidateLongTermMemory(event, {
    messages: context.messages.slice(0, 5)
  }, { last_consolidated_update_id: 100 }), false);
  assert.equal(shouldConsolidateLongTermMemory({
    ...event, text: "Запомни: я предпочитаю короткие ответы"
  }, { messages: [] }, {}), true);
  assert.equal(shouldConsolidateLongTermMemory({ ...event, text: "Забудь, что я люблю шахматы" }, { messages: [] }, {}), true);
  assert.equal(shouldConsolidateLongTermMemory({ ...event, text: "Очисти всю память" }, { messages: [] }, {}), true);
});

test("merges stable facts but rejects secrets and sensitive personal data", () => {
  const event = {
    chat_id: 100,
    type: "private_message",
    update_id: 109,
    event_id: "telegram:100:109"
  };
  const next = mergeLongTermMemory({}, {
    summary: "Предпочитает краткие ответы.",
    facts: [
      { key: "style", value: "Краткие и конкретные ответы" },
      { key: "api-key", value: "секретный токен 123" },
      { key: "medical", value: "медицинский диагноз" }
    ]
  }, event);
  assert.equal(next.facts.length, 1);
  assert.equal(next.facts[0].key, "style");
  assert.equal(next.last_consolidated_update_id, 109);
  const forgotten = mergeLongTermMemory(next, { facts: [], remove_keys: ["style"] }, { ...event, update_id: 110 });
  assert.deepEqual(forgotten.facts, []);
  const cleared = mergeLongTermMemory(next, { clear_memory: true }, { ...event, update_id: 111 });
  assert.equal(cleared.summary, "");
  assert.deepEqual(cleared.facts, []);
});

test("selects a bounded set of relevant durable facts without another model call", () => {
  const facts = [
    { key: "language", value: "Предпочитает русский язык" },
    { key: "games", value: "Любит Skyrim и Cyberpunk" },
    { key: "robotics", value: "Разрабатывает робототехнику" },
    { key: "work", value: "Работает программистом" }
  ];
  assert.deepEqual(selectRelevantMemoryFacts(facts, "Обсудим робототехнику", 2), [facts[2]]);
  assert.equal(isExplicitMemoryClear({ text: "Очисти всю память" }), true);
  assert.equal(isExplicitMemoryClear({ text: "Запомни мой проект" }), false);
});

test("builds a structured, privacy-restricted memory consolidation request", () => {
  const event = { chat_id: 100, type: "private_message", update_id: 108, text: "Проектирую робота" };
  const messages = buildMemoryConsolidationMessages(event, {
    messages: [{ role: "user", text: "Проектирую робота" }]
  }, {});
  assert.equal(messages[0].role, "system");
  assert.match(messages[0].content, /Никогда не сохраняй пароли/);
  assert.match(messages[0].content, /remove_keys/);
  assert.equal(messages[1].role, "user");
  assert.match(messages[1].content, /Проектирую робота/);
});
