const COMMAND_ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;

export function validateCommand(commandId, command) {
  if (typeof commandId !== "string" || !COMMAND_ID_PATTERN.test(commandId)) {
    throw new Error("Invalid command ID");
  }
  if (!command || typeof command !== "object" || Array.isArray(command)) {
    throw new Error("Command must be a JSON object");
  }
  if (!["send_message", "send_voice"].includes(command.action)) {
    throw new Error("Unsupported command action");
  }

  const chatId = Number(command.chat_id);
  if (!Number.isSafeInteger(chatId)) {
    throw new Error("chat_id must be a numeric Telegram chat ID");
  }
  const replyTo = command.reply_to_message_id == null
    ? null
    : Number(command.reply_to_message_id);
  if (replyTo !== null && (!Number.isSafeInteger(replyTo) || replyTo < 1)) {
    throw new Error("reply_to_message_id must be a positive integer");
  }

  if (command.action === "send_message") {
    if (typeof command.text !== "string" || !command.text.trim() || command.text.length > 4096) {
      throw new Error("text must contain 1..4096 characters");
    }
    return {
      action: "send_message",
      chat_id: chatId,
      text: command.text,
      reply_to_message_id: replyTo
    };
  }

  const voicePath = command.voice_path;
  if (typeof voicePath !== "string" ||
      voicePath !== voicePath.split(/[\\\\/]/u).at(-1) ||
      !/^[A-Za-z0-9_.-]{1,180}\\.(?:ogg|mp3)$/iu.test(voicePath)) {
    throw new Error("voice_path must be a safe local .ogg or .mp3 filename");
  }
  const caption = command.caption == null ? "" : command.caption;
  if (typeof caption !== "string" || caption.length > 1024) {
    throw new Error("caption must contain at most 1024 characters");
  }
  return {
    action: "send_voice",
    chat_id: chatId,
    voice_path: voicePath,
    caption,
    reply_to_message_id: replyTo
  };
}
