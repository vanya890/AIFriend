import fs from "node:fs/promises";
import path from "node:path";
import { collectOnce } from "./index.js";

const ids = process.argv.slice(2).map(value => Number(value));
if (!ids.length || ids.some(id => !Number.isSafeInteger(id) || id < 0)) {
  throw new Error("Pass one or more valid Telegram update IDs");
}
if (new Set(ids).size !== ids.length) {
  throw new Error("Duplicate update IDs are not allowed");
}

const directory = process.env.AIFRIEND_RAW_UPDATE_DIR;
if (!directory) throw new Error("Missing AIFRIEND_RAW_UPDATE_DIR");

const updates = [];
for (const id of ids) {
  const filePath = path.join(directory, id + ".json");
  const record = JSON.parse(await fs.readFile(filePath, "utf8"));
  if (record.update?.update_id !== id) {
    throw new Error("Archived update ID mismatch for " + id);
  }
  updates.push(record.update);
}

const result = await collectOnce({
  updatesOverride: updates,
  replayProcessedIds: ids
});
console.log(JSON.stringify({
  replayed_update_ids: ids,
  ...result
}));
