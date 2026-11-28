import fs from "node:fs/promises";
import path from "node:path";
import { sendMessage, sendVoice } from "./telegram.js";
import { recordBotReply } from "./context.js";
import { validateCommand } from "./commands.js";
import { safeErrorDetail } from "./error-details.js";

const commandId = process.env.AIFRIEND_COMMAND_ID || "";
const commandDirectory = process.env.AIFRIEND_COMMAND_DIR;
const contextDirectory = process.env.AIFRIEND_CONTEXT_DIR;
const mediaDirectory = process.env.AIFRIEND_MEDIA_DIR || "/tmp/aifriend-media";
const stage = process.env.AIFRIEND_COMMAND_STAGE || "send";

if (!/^[A-Za-z0-9_-]{1,100}$/.test(commandId)) throw new Error("Invalid AIFRIEND_COMMAND_ID");
if (!commandDirectory || !contextDirectory) throw new Error("Missing private command/context directory");
if (!["claim", "send"].includes(stage)) throw new Error("AIFRIEND_COMMAND_STAGE must be claim or send");

const commandPath = path.join(commandDirectory, `${commandId}.json`);
const processingDirectory = path.join(commandDirectory, "processing");
const failedDirectory = path.join(commandDirectory, "failed");
const sentDirectory = path.join(commandDirectory, "sent");
const processingPath = path.join(processingDirectory, `${commandId}.json`);
const failedPath = path.join(failedDirectory, `${commandId}.json`);
const sentPath = path.join(sentDirectory, `${commandId}.json`);

async function exists(filePath) {
  try { await fs.access(filePath); return true; }
  catch (error) { if (error.code === "ENOENT") return false; throw error; }
}

async function writeJsonAtomic(filePath, value) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.tmp`;
  await fs.writeFile(temporary, JSON.stringify(value, null, 2) + "\n", {
    encoding: "utf8",
    flag: "wx"
  });
  await fs.rename(temporary, filePath);
}

async function removeIfExists(filePath) {
  try { await fs.unlink(filePath); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
}

async function markUnknown(error, reason = "Telegram did not provide a confirmed send result.") {
  await writeJsonAtomic(failedPath, {
    command_id: commandId,
    status: "delivery_unknown",
    reason,
    recorded_at: new Date().toISOString(),
    ...(error ? {
      diagnostics: {
        error_type: error?.name || "Error",
        error_detail: safeErrorDetail(error)
      }
    } : {})
  });
  await removeIfExists(processingPath);
  await removeIfExists(commandPath);
}

if (await exists(sentPath)) {
  const previous = JSON.parse(await fs.readFile(sentPath, "utf8"));
  console.log(JSON.stringify({ status: "already_sent", command_id: commandId, message_id: previous.message_id }));
  process.exit(0);
}

if (await exists(failedPath)) {
  const previous = JSON.parse(await fs.readFile(failedPath, "utf8"));
  console.log(JSON.stringify({ status: previous.status || "already_failed", command_id: commandId }));
  process.exit(0);
}

let command;
try {
  command = validateCommand(commandId, JSON.parse(await fs.readFile(commandPath, "utf8")));
} catch (error) {
  if (stage === "claim" && error.code === "ENOENT") throw error;
  if (stage === "claim") {
    await fs.mkdir(failedDirectory, { recursive: true });
    await writeJsonAtomic(failedPath, {
      command_id: commandId,
      status: "rejected",
      reason: error.message,
      recorded_at: new Date().toISOString()
    });
    await removeIfExists(commandPath);
    console.log(JSON.stringify({ status: "rejected", command_id: commandId }));
    process.exit(0);
  }
  throw error;
}

if (stage === "claim") {
  if (await exists(processingPath)) {
    await fs.mkdir(failedDirectory, { recursive: true });
    await markUnknown(null, "A previous worker stopped after claiming this command. It was not resent to avoid a duplicate.");
    console.log(JSON.stringify({ status: "delivery_unknown", command_id: commandId }));
    process.exit(0);
  }
  await writeJsonAtomic(processingPath, {
    command_id: commandId,
    status: "sending",
    started_at: new Date().toISOString()
  });
  console.log(JSON.stringify({ status: "claimed", command_id: commandId }));
  process.exit(0);
}

if (!(await exists(processingPath))) throw new Error("Command has no persisted processing marker; refusing to send");

let sent;
try {
  sent = command.action === "send_voice"
    ? await sendVoice(command.chat_id, command.voice_path, command.caption, command.reply_to_message_id, { directory: mediaDirectory })
    : await sendMessage(command.chat_id, command.text, command.reply_to_message_id);
} catch (error) {
  await fs.mkdir(failedDirectory, { recursive: true });
  await markUnknown(error);
  console.log(JSON.stringify({ status: "delivery_unknown", command_id: commandId, error_type: error?.name || "Error" }));
  process.exit(0);
}

const replyText = command.action === "send_voice"
  ? (command.caption || "[Голосовой ответ Layla]")
  : (sent.text || command.text);

await recordBotReply(command.chat_id, {
  message_id: sent.message_id,
  text: replyText,
  content_type: command.action === "send_voice" ? "voice" : "text",
  date: sent.date,
  reply_to_message: command.reply_to_message_id == null
    ? null
    : { message_id: command.reply_to_message_id }
}, { directory: contextDirectory });

await fs.mkdir(sentDirectory, { recursive: true });
await writeJsonAtomic(sentPath, {
  command_id: commandId,
  chat_id: command.chat_id,
  action: command.action,
  message_id: sent.message_id,
  sent_at: new Date().toISOString()
});
await removeIfExists(processingPath);
await removeIfExists(commandPath);

console.log(JSON.stringify({ status: "sent", command_id: commandId, message_id: sent.message_id, action: command.action }));
