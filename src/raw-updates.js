import fs from "node:fs/promises";
import path from "node:path";
import { sanitizeTelegramUpdate } from "./message-content.js";

export const DEFAULT_RAW_UPDATE_LIMIT = 500;

function validUpdateId(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

/**
 * Preserve Telegram Updates in the private runtime after strict-secret redaction.
 * This must run before extraction or the public offset is advanced.
 */
export async function persistRawUpdates(updates, options = {}) {
  if (!Array.isArray(updates)) throw new TypeError("updates must be an array");
  const directory = options.directory || process.env.AIFRIEND_RAW_UPDATE_DIR;
  if (!directory) throw new Error("Missing AIFRIEND_RAW_UPDATE_DIR");

  const limit = Number.isSafeInteger(options.limit) && options.limit > 0
    ? options.limit
    : DEFAULT_RAW_UPDATE_LIMIT;
  await fs.mkdir(directory, { recursive: true });

  let saved = 0;
  for (const update of updates) {
    if (!update || !validUpdateId(update.update_id)) {
      throw new Error("Telegram Update has an invalid update_id");
    }

    const filePath = path.join(directory, `${update.update_id}.json`);
    try {
      await fs.access(filePath);
      continue;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }

    const temporary = `${filePath}.${process.pid}.tmp`;
    const record = {
      schema_version: 1,
      captured_at: new Date().toISOString(),
      update: sanitizeTelegramUpdate(update)
    };
    await fs.writeFile(temporary, JSON.stringify(record, null, 2) + "\n", {
      encoding: "utf8",
      flag: "wx"
    });
    try {
      await fs.rename(temporary, filePath);
      saved++;
    } catch (error) {
      try { await fs.unlink(temporary); } catch {}
      if (error.code !== "EEXIST") throw error;
    }
  }

  const names = (await fs.readdir(directory))
    .filter(name => /^\d+\.json$/.test(name))
    .sort((a, b) => Number(a.slice(0, -5)) - Number(b.slice(0, -5)));
  const excess = names.length - limit;
  for (const name of names.slice(0, Math.max(0, excess))) {
    await fs.unlink(path.join(directory, name));
  }

  return { captured: saved, retained: Math.min(names.length, limit) };
}
