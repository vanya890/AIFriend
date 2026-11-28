import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { collectOnce } from "./index.js";
import { sendMessage } from "./telegram.js";
import { recordBotReply } from "./context.js";
import { validateCommand } from "./commands.js";
import { safeErrorDetail } from "./error-details.js";

const execFileAsync = promisify(execFile);
const MAIN_REPO = process.cwd();
const PRIVATE_REPO = process.env.AIFRIEND_RUNTIME_DIR || path.join(MAIN_REPO, "AgentSharedMemory");
const CONTEXT_DIR = process.env.AIFRIEND_CONTEXT_DIR || path.join(PRIVATE_REPO, "temporary/aifriend/chats");
const COMMAND_DIR = process.env.AIFRIEND_COMMAND_DIR || path.join(PRIVATE_REPO, "temporary/aifriend/commands");
const RUNTIME_DIR = path.join(PRIVATE_REPO, "temporary/aifriend/runtime");
const RAW_UPDATE_DIR = process.env.AIFRIEND_RAW_UPDATE_DIR || path.join(PRIVATE_REPO, "temporary/aifriend/raw-updates");
const SESSION_FILE = path.join(RUNTIME_DIR, "session.json");
const SESSION_MINUTES = boundedInteger(process.env.AIFRIEND_SESSION_MINUTES, 18, 1, 18);
const POLL_SECONDS = boundedInteger(process.env.AIFRIEND_POLL_SECONDS, 8, 1, 45);
const MAX_COMMANDS_PER_CYCLE = 20;
const SESSION_ID = String(process.env.GITHUB_RUN_ID || ("local-" + Date.now()));

function boundedInteger(value, fallback, min, max) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? Math.max(min, Math.min(max, parsed)) : fallback;
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function isMissing(error) {
  return error && error.code === "ENOENT";
}

async function git(directory, args) {
  const details = { stage: "git", directory: path.basename(directory), args };
  console.log(JSON.stringify({ ...details, phase: "start" }));
  try {
    const result = await execFileAsync("git", args, {
      cwd: directory,
      maxBuffer: 8 * 1024 * 1024,
      timeout: 45_000,
      killSignal: "SIGTERM",
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }
    });
    console.log(JSON.stringify({ ...details, phase: "completed" }));
    return result;
  } catch (error) {
    console.error(JSON.stringify({
      ...details,
      phase: "failed",
      error_type: error.name || "Error",
      error_code: error.code || null,
      timed_out: Boolean(error.killed)
    }));
    throw error;
  }
}

async function refreshRepo(directory, branch) {
  console.log(JSON.stringify({ stage: "refresh_repo", directory: path.basename(directory), phase: "start" }));
  await git(directory, ["fetch", "origin", branch]);
  await git(directory, ["rebase", "origin/" + branch]);
  console.log(JSON.stringify({ stage: "refresh_repo", directory: path.basename(directory), phase: "completed" }));
}

async function commitAndPush(directory, branch, paths, message) {
  await git(directory, ["add", "--", ...paths]);

  try {
    await git(directory, ["diff", "--cached", "--quiet"]);
    return false;
  } catch (error) {
    if (error.code !== 1) throw error;
  }

  await git(directory, ["config", "user.name", "github-actions[bot]"]);
  await git(directory, ["config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com"]);
  await git(directory, ["commit", "-m", message]);

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await git(directory, ["push", "origin", "HEAD:refs/heads/" + branch]);
      return true;
    } catch (error) {
      if (attempt === 2) throw error;
      await git(directory, ["fetch", "origin", branch]);
      await git(directory, ["rebase", "origin/" + branch]);
    }
  }
  return false;
}

async function persistPrivate(message) {
  return commitAndPush(
    PRIVATE_REPO,
    "aifriend-runtime",
    ["temporary/aifriend/chats", "temporary/aifriend/commands", "temporary/aifriend/runtime", "temporary/aifriend/raw-updates"],
    message
  );
}

async function writeJsonAtomic(filePath, value) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temp = filePath + ".tmp";
  await fs.writeFile(temp, JSON.stringify(value, null, 2) + "\n", "utf8");
  await fs.rename(temp, filePath);
}

async function exists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

async function unlinkIfExists(filePath) {
  try {
    await fs.unlink(filePath);
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
}

async function readJson(filePath) {
  return JSON.parse(await fs.readFile(filePath, "utf8"));
}

function safeCommandId(fileName) {
  const id = fileName.endsWith(".json") ? fileName.slice(0, -5) : "";
  return /^[A-Za-z0-9_-]{1,100}$/.test(id) ? id : null;
}

function commandPaths(commandId) {
  return {
    queued: path.join(COMMAND_DIR, commandId + ".json"),
    processing: path.join(COMMAND_DIR, "processing", commandId + ".json"),
    sent: path.join(COMMAND_DIR, "sent", commandId + ".json"),
    failed: path.join(COMMAND_DIR, "failed", commandId + ".json")
  };
}

async function rejectCommand(commandId, status, reason, diagnostics = null) {
  const files = commandPaths(commandId);
  await writeJsonAtomic(files.failed, {
    command_id: commandId,
    status,
    reason,
    recorded_at: new Date().toISOString(),
    ...(diagnostics ? { diagnostics } : {})
  });
  await unlinkIfExists(files.processing);
  await unlinkIfExists(files.queued);
  await persistPrivate("chore: record AIFriend command outcome");
}

async function executeCommand(commandId) {
  const files = commandPaths(commandId);

  if (await exists(files.sent)) {
    await unlinkIfExists(files.queued);
    await persistPrivate("chore: clean up duplicate AIFriend command");
    return "already_sent";
  }

  if (await exists(files.processing)) {
    await rejectCommand(
      commandId,
      "delivery_unknown",
      "A previous worker stopped after marking this command as sending. It was not resent to avoid a duplicate."
    );
    return "delivery_unknown";
  }

  let command;
  try {
    command = validateCommand(commandId, await readJson(files.queued));
  } catch (error) {
    await rejectCommand(commandId, "rejected", error.message);
    return "rejected";
  }

  await writeJsonAtomic(files.processing, {
    command_id: commandId,
    status: "sending",
    started_at: new Date().toISOString()
  });
  await persistPrivate("chore: claim AIFriend Telegram command");

  let telegramMessage;
  try {
    telegramMessage = await sendMessage(
      command.chat_id,
      command.text,
      command.reply_to_message_id
    );
  } catch (error) {
    const diagnostics = {
      error_type: error?.name || "Error",
      error_detail: safeErrorDetail(error)
    };
    await rejectCommand(
      commandId,
      "delivery_unknown",
      "Telegram did not provide a confirmed send result. The command was not retried automatically.",
      diagnostics
    );
    console.error(JSON.stringify({ command_id: commandId, status: "delivery_unknown", error_type: diagnostics.error_type }));
    return "delivery_unknown";
  }

  await recordBotReply(command.chat_id, {
    message_id: telegramMessage.message_id,
    text: telegramMessage.text || command.text,
    date: telegramMessage.date,
    reply_to_message: command.reply_to_message_id == null
      ? null
      : { message_id: command.reply_to_message_id }
  }, { directory: CONTEXT_DIR });

  await writeJsonAtomic(files.sent, {
    command_id: commandId,
    chat_id: command.chat_id,
    message_id: telegramMessage.message_id,
    sent_at: new Date().toISOString()
  });
  await unlinkIfExists(files.processing);
  await unlinkIfExists(files.queued);
  await persistPrivate("chore: record confirmed AIFriend Telegram delivery");
  return "sent";
}

async function processPendingCommands() {
  await fs.mkdir(COMMAND_DIR, { recursive: true });
  await fs.mkdir(path.join(COMMAND_DIR, "sent"), { recursive: true });
  await fs.mkdir(path.join(COMMAND_DIR, "failed"), { recursive: true });
  await fs.mkdir(path.join(COMMAND_DIR, "processing"), { recursive: true });

  const files = (await fs.readdir(COMMAND_DIR))
    .filter(name => name.endsWith(".json"))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .slice(0, MAX_COMMANDS_PER_CYCLE);

  const counts = { sent: 0, rejected: 0, delivery_unknown: 0, already_sent: 0 };
  for (const fileName of files) {
    const commandId = safeCommandId(fileName);
    if (!commandId) continue;
    const outcome = await executeCommand(commandId);
    counts[outcome] = (counts[outcome] || 0) + 1;
  }
  return counts;
}

async function saveSessionStatus(status, startedAt, expiresAt, totals, failure = null) {
  await writeJsonAtomic(SESSION_FILE, {
    schema_version: 1,
    session_id: SESSION_ID,
    status,
    started_at: startedAt,
    expires_at: expiresAt,
    finished_at: status === "active" ? null : new Date().toISOString(),
    totals,
    ...(failure ? { failure } : {})
  });
  await persistPrivate("chore: update AIFriend live session status");
}

async function main() {
  if (!process.env.TELEGRAM_BOT_TOKEN) throw new Error("Missing TELEGRAM_BOT_TOKEN");

  await fs.mkdir(CONTEXT_DIR, { recursive: true });
  await fs.mkdir(COMMAND_DIR, { recursive: true });
  await fs.mkdir(RUNTIME_DIR, { recursive: true });
  await fs.mkdir(RAW_UPDATE_DIR, { recursive: true });
  await fs.mkdir(path.join(COMMAND_DIR, "sent"), { recursive: true });
  await fs.mkdir(path.join(COMMAND_DIR, "failed"), { recursive: true });
  await fs.mkdir(path.join(COMMAND_DIR, "processing"), { recursive: true });

  await refreshRepo(MAIN_REPO, "main");
  await refreshRepo(PRIVATE_REPO, "aifriend-runtime");

  const startedAt = new Date().toISOString();
  const expiresAt = new Date(Date.now() + SESSION_MINUTES * 60_000).toISOString();
  const stopAt = Date.parse(expiresAt);
  const totals = {
    polls: 0,
    received_updates: 0,
    private_commands_sent: 0,
    private_commands_rejected: 0,
    private_commands_delivery_unknown: 0
  };

  let finalStatus = "completed";
  let failure = null;
  await saveSessionStatus("active", startedAt, expiresAt, totals);

  try {
    let consecutivePollErrors = 0;
    while (Date.now() < stopAt) {
      console.log(JSON.stringify({ stage: "pre_poll_refresh", phase: "start", poll: totals.polls + 1 }));
      await refreshRepo(MAIN_REPO, "main");
      await refreshRepo(PRIVATE_REPO, "aifriend-runtime");
      console.log(JSON.stringify({ stage: "pre_poll_refresh", phase: "completed", poll: totals.polls + 1 }));

      const remainingSeconds = Math.max(0, Math.floor((stopAt - Date.now()) / 1000));
      const timeoutSeconds = Math.min(POLL_SECONDS, remainingSeconds);
      let collection;
      try {
        console.log(JSON.stringify({ stage: "telegram_poll", phase: "start", poll: totals.polls + 1, timeout_seconds: timeoutSeconds }));
        collection = await collectOnce({ timeoutSeconds });
        console.log(JSON.stringify({ stage: "telegram_poll", phase: "completed", poll: totals.polls + 1, received_updates: collection.received_updates }));
        consecutivePollErrors = 0;
      } catch (error) {
        consecutivePollErrors++;
        console.error(JSON.stringify({
          stage: "telegram_poll",
          error_type: error.name || "Error",
          consecutive_errors: consecutivePollErrors
        }));
        await persistPrivate("chore: preserve AIFriend context after poll error");
        if (consecutivePollErrors >= 5) throw error;
        await delay(Math.min(10_000, consecutivePollErrors * 2_000));
        continue;
      }

      totals.polls++;
      totals.received_updates += collection.received_updates;

      // Persist private message bodies before publishing the offset that acknowledges them.
      // If the public push fails, Telegram will redeliver the updates and the private
      // context writer deduplicates them by event_id.
      await persistPrivate("chore: persist AIFriend live chat context");
      await commitAndPush(MAIN_REPO, "main", ["data/state.json"], "chore: collect Telegram updates");

      // ChatGPT may have added commands while the Telegram long poll was waiting.
      await refreshRepo(PRIVATE_REPO, "aifriend-runtime");
      const commandCounts = await processPendingCommands();
      totals.private_commands_sent += commandCounts.sent;
      totals.private_commands_rejected += commandCounts.rejected;
      totals.private_commands_delivery_unknown += commandCounts.delivery_unknown;

      if (collection.received_updates || Object.values(commandCounts).some(value => value > 0)) {
        console.log(JSON.stringify({
          poll: totals.polls,
          received_updates: collection.received_updates,
          commands: commandCounts,
          content_diagnostics: collection.content_diagnostics
        }));
      }
    }
  } catch (error) {
    finalStatus = "failed";
    failure = error.name || "Error";
    throw error;
  } finally {
    await saveSessionStatus(finalStatus, startedAt, expiresAt, totals, failure);
    console.log(JSON.stringify({
      session_id: SESSION_ID,
      status: finalStatus,
      totals
    }));
  }
}

await main();
