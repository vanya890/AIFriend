import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { persistRawUpdates } from "../src/raw-updates.js";

test("persists the complete Telegram Update before extraction", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "aifriend-raw-"));
  try {
    const update = {
      update_id: 42,
      message: {
        message_id: 7,
        chat: { id: -100123, type: "supergroup" },
        text: "исходный текст",
        entities: [{ type: "bold", offset: 0, length: 8 }]
      }
    };
    const result = await persistRawUpdates([update], { directory });
    const stored = JSON.parse(await fs.readFile(path.join(directory, "42.json"), "utf8"));
    assert.deepEqual(stored.update, update);
    assert.equal(result.captured, 1);
    assert.equal(result.retained, 1);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("redacts strict secrets before writing the raw update archive", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "aifriend-raw-"));
  try {
    const update = {
      update_id: 77,
      message: { text: "token: ghp_123456789012345678901234567890AB and password: hunter2" }
    };
    await persistRawUpdates([update], { directory });
    const stored = JSON.parse(await fs.readFile(path.join(directory, "77.json"), "utf8"));
    assert.doesNotMatch(JSON.stringify(stored), /ghp_|hunter2/u);
    assert.match(stored.update.message.text, /СТРОГИЙ СЕКРЕТ УДАЛЁН ДО СОХРАНЕНИЯ/u);
    assert.match(update.message.text, /ghp_/u);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("is idempotent for redelivered update IDs and preserves the first raw payload", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "aifriend-raw-"));
  try {
    await persistRawUpdates([{ update_id: 8, message: { text: "first" } }], { directory });
    const result = await persistRawUpdates([{ update_id: 8, message: { text: "second" } }], { directory });
    const stored = JSON.parse(await fs.readFile(path.join(directory, "8.json"), "utf8"));
    assert.equal(stored.update.message.text, "first");
    assert.equal(result.captured, 0);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("rejects malformed updates instead of acknowledging them", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "aifriend-raw-"));
  try {
    await assert.rejects(
      persistRawUpdates([{ message: { text: "missing update_id" } }], { directory }),
      /invalid update_id/
    );
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("keeps only the newest configured number of raw updates", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "aifriend-raw-"));
  try {
    await persistRawUpdates(
      [1, 2, 3].map(update_id => ({ update_id })),
      { directory, limit: 2 }
    );
    assert.deepEqual((await fs.readdir(directory)).sort(), ["2.json", "3.json"]);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
