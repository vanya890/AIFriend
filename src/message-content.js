const CONTENT_FIELDS = [
  "animation", "audio", "document", "paid_media", "photo", "sticker",
  "story", "video", "video_note", "voice", "contact", "dice", "game",
  "location", "venue", "poll", "checklist", "invoice", "successful_payment",
  "users_shared", "chat_shared", "web_app_data", "passport_data",
  "new_chat_members", "left_chat_member", "new_chat_title",
  "new_chat_photo", "delete_chat_photo", "group_chat_created",
  "supergroup_chat_created", "channel_chat_created", "message_auto_delete_timer_changed",
  "forum_topic_created", "forum_topic_edited", "forum_topic_closed",
  "forum_topic_reopened", "general_forum_topic_hidden",
  "general_forum_topic_unhidden", "write_access_allowed",
  "proximity_alert_triggered", "boost_added", "chat_boost",
  "giveaway", "giveaway_winners", "giveaway_created", "video_chat_scheduled",
  "video_chat_started", "video_chat_ended", "video_chat_participants_invited",
  "purchased_paid_media"
];

/**
 * Extracts the actual user-authored body without inventing placeholder text.
 * Media/service messages retain their Telegram content type even when no
 * text or caption exists.
 */
export function extractMessageContent(message = {}) {
  const contentType = CONTENT_FIELDS.find(field => message[field] != null) || "unknown";
  if (typeof message.text === "string") {
    return {
      content_type: contentType === "unknown" ? "text" : contentType,
      text: message.text,
      text_source: "text",
      ...(Array.isArray(message.entities) ? { entities: message.entities } : {})
    };
  }
  if (typeof message.caption === "string") {
    return {
      content_type: contentType === "unknown" ? "caption" : contentType,
      text: message.caption,
      text_source: "caption",
      ...(Array.isArray(message.caption_entities) ? { entities: message.caption_entities } : {})
    };
  }
  return { content_type: contentType, text: null, text_source: null };
}

export function summarizeUpdateContent(updates = []) {
  const summary = {
    update_types: {},
    message_content_types: {},
    messages_with_text: 0,
    messages_with_caption: 0,
    messages_without_body: 0
  };

  for (const update of updates) {
    const updateType = [
      "channel_post", "edited_channel_post", "message", "edited_message",
      "my_chat_member", "chat_member", "callback_query"
    ].find(key => update[key] != null) || "other";
    summary.update_types[updateType] = (summary.update_types[updateType] || 0) + 1;

    const message = update.message || update.edited_message ||
      update.channel_post || update.edited_channel_post;
    if (!message) continue;

    const content = extractMessageContent(message);
    summary.message_content_types[content.content_type] =
      (summary.message_content_types[content.content_type] || 0) + 1;
    if (content.text_source === "text") summary.messages_with_text++;
    else if (content.text_source === "caption") summary.messages_with_caption++;
    else summary.messages_without_body++;
  }
  return summary;
}

/**
 * Telegram may omit message_thread_id for channel-authored messages in a
 * non-forum discussion supergroup. Keep channel-authored discussion messages
 * so their sender_chat identity can be matched against known channel threads.
 * Ordinary bot messages without sender_chat remain filtered.
 */
export function isIncomingMessage(message = {}) {
  if (!message.from?.is_bot) return true;
  const isDiscussion = message.chat?.type === "group" || message.chat?.type === "supergroup";
  return isDiscussion && Boolean(message.sender_chat) && (
    Number.isSafeInteger(message.message_thread_id) ||
    message.sender_chat.type === "channel"
  );
}
