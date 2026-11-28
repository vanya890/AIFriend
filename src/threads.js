const MAX_DISCUSSION_MESSAGE_LINKS = 20000;

export function channelPostKey(channelId, postMessageId) {
  return `${channelId}:${postMessageId}`;
}

function validId(value) {
  return Number.isSafeInteger(Number(value)) && Number(value) !== 0;
}

function discussionState(state, discussionChatId, title = null) {
  state.discussions ||= {};
  const key = String(discussionChatId);
  state.discussions[key] ||= { title, message_links: {} };
  const entry = state.discussions[key];
  if (title) entry.title = title;
  entry.message_links ||= {};
  return entry;
}

function rememberDiscussionMessage(state, discussionChatId, messageId, thread) {
  if (!validId(messageId)) return;
  const discussion = discussionState(state, discussionChatId);
  const links = discussion.message_links;
  links[String(messageId)] = { ...thread };

  const ids = Object.keys(links);
  if (ids.length > MAX_DISCUSSION_MESSAGE_LINKS) {
    for (const oldId of ids.slice(0, ids.length - MAX_DISCUSSION_MESSAGE_LINKS)) {
      delete links[oldId];
    }
  }
}

/**
 * Link Telegram's automatically forwarded discussion root to its one canonical
 * channel post. The public map contains IDs only, never comment text or authors.
 */
export function linkAutomaticForward(state, message) {
  const origin = message?.forward_origin;
  const discussionChatId = message?.chat?.id;
  const discussionRootId = message?.message_id;
  if (
    message?.is_automatic_forward !== true ||
    origin?.type !== "channel" ||
    !validId(origin.chat?.id) ||
    !validId(origin.message_id) ||
    !validId(discussionChatId) ||
    !validId(discussionRootId)
  ) {
    return null;
  }

  const channelId = Number(origin.chat.id);
  const channelPostId = Number(origin.message_id);
  const discussionId = Number(discussionChatId);
  const rootId = Number(discussionRootId);
  const postKey = channelPostKey(channelId, channelPostId);
  const thread = {
    channel_id: channelId,
    channel_post_id: channelPostId,
    discussion_chat_id: discussionId,
    discussion_root_id: rootId,
    post_key: postKey
  };

  state.posts ||= {};
  const post = state.posts[postKey] ||= { messages: [] };
  post.discussion_chat_id = discussionId;
  post.discussion_root_id = rootId;

  discussionState(state, discussionId, message.chat?.title || null);
  rememberDiscussionMessage(state, discussionId, rootId, thread);
  return thread;
}

/**
 * Resolve a comment to the original channel post. A direct reply inherits the
 * parent's link; a nested reply inherits the link of its comment parent.
 * message_thread_id is used only when it already maps to a known channel root.
 */
export function resolveDiscussionThread(state, message) {
  const discussionChatId = message?.chat?.id;
  const messageId = message?.message_id;
  if (!validId(discussionChatId) || !validId(messageId)) return null;

  const discussion = state.discussions?.[String(discussionChatId)];
  const links = discussion?.message_links || {};
  const replyToId = message.reply_to_message?.message_id;
  const threadId = message.message_thread_id;
  let thread = null;

  if (validId(replyToId)) {
    thread = links[String(replyToId)] || null;
  }
  if (!thread && validId(threadId)) {
    thread = links[String(threadId)] || null;
  }
  if (!thread && message.reply_to_message?.is_automatic_forward === true) {
    thread = linkAutomaticForward(state, {
      ...message.reply_to_message,
      chat: message.reply_to_message.chat || message.chat
    });
  }

  // Some channel-authored messages in non-forum discussion groups have neither
  // reply_to_message nor message_thread_id. Associate them only when sender_chat
  // identifies a channel with exactly one known post in this discussion chat.
  if (!thread && validId(message.sender_chat?.id)) {
    const candidates = new Map();
    for (const known of Object.values(links)) {
      if (Number(known.channel_id) === Number(message.sender_chat.id)) {
        candidates.set(known.post_key, known);
      }
    }
    if (candidates.size === 1) thread = [...candidates.values()][0];
  }

  if (!thread) return null;

  const resolved = {
    ...thread,
    ...(validId(replyToId) ? { parent_message_id: Number(replyToId) } : {}),
    ...(validId(threadId) ? { message_thread_id: Number(threadId) } : {})
  };
  rememberDiscussionMessage(state, discussionChatId, messageId, thread);
  return resolved;
}
