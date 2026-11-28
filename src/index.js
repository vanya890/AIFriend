import fs from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { getUpdates } from "./telegram.js";
import { loadState, saveState, wasProcessed, markProcessed, rememberMessage } from "./memory.js";
import { saveTelegramMedia } from "./media.js";
import { appendChatContext, getMediaReference, pruneProcessedPending } from "./context.js";
import { channelPostKey, linkAutomaticForward, resolveDiscussionThread } from "./threads.js";
import { extractMessageContent, summarizeUpdateContent, isIncomingMessage } from "./message-content.js";
import { persistRawUpdates } from "./raw-updates.js";

export async function collectOnce({ timeoutSeconds = 0, updatesOverride = null, replayProcessedIds = [] } = {}) {
  const state = await loadState();
  let processedUpdateIds = [];
  try {
    const ledger = JSON.parse(await fs.readFile("data/processed.json", "utf8"));
    processedUpdateIds = Array.isArray(ledger.update_ids) ? ledger.update_ids : [];
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  const prunedPending = await pruneProcessedPending(process.env.AIFRIEND_CONTEXT_DIR, processedUpdateIds);
  const updates = Array.isArray(updatesOverride)
    ? updatesOverride
    : await getUpdates(state.offset, timeoutSeconds);
  const replayIds = new Set(replayProcessedIds);
  // Preserve exact Telegram payloads before extraction, deduplication or offset changes.
  await persistRawUpdates(updates);
  let changed = false;
  let linkedDiscussionMessages = 0;
  let unlinkedDiscussionMessages = 0;
  const contentDiagnostics = summarizeUpdateContent(updates);

  function appendInbox(entry) {
    state.inbox ||= [];
    state.inbox.push(entry);
    if (state.inbox.length > 10000) state.inbox.splice(0, state.inbox.length - 10000);
  }

  async function recordIncoming(message, updateId, role, type, options = {}) {
    const mediaReference = getMediaReference(message);
    const media = mediaReference ? await saveTelegramMedia(message, message.chat) : null;
    const content = extractMessageContent(message);
    await appendChatContext(message.chat.id, {
      role,
      source: "telegram",
      type,
      update_id: updateId,
      message_id: message.message_id,
      chat_type: message.chat.type,
      reply_to_message_id: message.reply_to_message?.message_id || null,
      ...(message.message_thread_id ? { message_thread_id: message.message_thread_id } : {}),
      ...(options.edited ? { edited: true, edit_date: message.edit_date || null } : {}),
      ...(message.is_automatic_forward && message.forward_origin?.type === "channel" ? {
        forward_origin: {
          channel_id: message.forward_origin.chat.id,
          channel_message_id: message.forward_origin.message_id,
          discussion_root_id: message.message_id
        }
      } : {}),
      ...(options.channelThread ? { channel_thread: options.channelThread } : {}),
      sender: {
        user_id: message.sender_chat ? null : (message.from?.id || null),
        is_bot: Boolean(message.from?.is_bot),
        username: message.sender_chat?.username || message.from?.username || null,
        display_name: message.sender_chat?.title || [message.from?.first_name, message.from?.last_name].filter(Boolean).join(" ") || message.chat.title || null,
        ...(message.sender_chat ? { sender_chat: {
          id: message.sender_chat.id,
          title: message.sender_chat.title || null,
          username: message.sender_chat.username || null,
          type: message.sender_chat.type || null
        } } : {})
      },
      ...content,
      date: message.date,
      status: options.status || (options.pending ? "pending" : "received"),
      ...(options.pending ? { groq_eligible: true } : {}),
      ...(mediaReference ? { media_reference: mediaReference } : {}),
      ...(media ? { media } : {})
    }, { pending: Boolean(options.pending) });
    return media;
  }

  for (const update of updates) {
    if (wasProcessed(state, update.update_id) && !replayIds.has(update.update_id)) continue;

    const channelPost = update.channel_post || update.edited_channel_post;
    if (channelPost) {
      const chat = channelPost.chat;
      state.channels[chat.id] = {
        id: chat.id,
        title: chat.title || String(chat.id),
        username: chat.username || null,
        last_seen_at: new Date().toISOString()
      };

      const key = channelPostKey(chat.id, channelPost.message_id);
      const type = update.edited_channel_post ? "edited_channel_post" : "channel_post";
      const media = await recordIncoming(channelPost, update.update_id, "channel", type);
      rememberMessage(state, key, {
        type,
        text: extractMessageContent(channelPost).text,
        message_id: channelPost.message_id,
        date: channelPost.date,
        from: chat.title || chat.username || String(chat.id),
        ...(media ? { media } : {})
      });
      appendInbox({
        update_id: update.update_id,
        type,
        canonical_post_key: key,
        channel_id: chat.id,
        channel_title: chat.title || null,
        channel_username: chat.username || null,
        post_id: channelPost.message_id,
        text: extractMessageContent(channelPost).text,
        ...(media ? { media } : {}),
        date: channelPost.date,
        received_at: new Date().toISOString(),
        status: "pending"
      });
    }

    const message = update.message || update.edited_message;
    const editedMessage = Boolean(update.edited_message);
    if (message && isIncomingMessage(message)) {
      if (message.is_automatic_forward && message.forward_origin?.type === "channel") {
        // This is the discussion group's copy of the channel post, not a second post
        // and not a user comment. Store it as context, but never queue it for a reply.
        const channelThread = linkAutomaticForward(state, message);
        await recordIncoming(message, update.update_id, "channel", "discussion_post_link", {
          status: "context_only",
          channelThread,
          edited: editedMessage
        });
      } else if (message.chat.type === "private") {
        // Private message bodies and sender metadata must never be committed to
        // the public AIFriend repository. The private branch is the source of truth.
        await recordIncoming(message, update.update_id, "user", "private_message", {
          pending: true,
          edited: editedMessage
        });
        state.private_chats = {};
        state.inbox = (state.inbox || []).filter(item =>
          !["private_message", "discussion_message", "discussion_post_link"].includes(item.type)
        );
      } else if (message.chat.type === "group" || message.chat.type === "supergroup") {
        const channelThread = resolveDiscussionThread(state, message);
        if (channelThread) linkedDiscussionMessages++;
        else unlinkedDiscussionMessages++;

        // Comment text, author data and reply relations are stored only in private
        // chat context. The public state stores the ID-only thread relationship.
        await recordIncoming(message, update.update_id, "user", "discussion_message", {
          pending: true,
          channelThread,
          edited: editedMessage
        });
        state.discussions[message.chat.id] ||= { title: message.chat.title || null };
        state.discussions[message.chat.id].last_seen_at = new Date().toISOString();
      }
    }

    markProcessed(state, update.update_id);
    state.offset = Math.max(state.offset, update.update_id + 1);
    changed = true;
  }

  if (changed) {
    // Public state must never contain private message bodies or discussion comments.
    state.private_chats = {};
    state.inbox = (state.inbox || []).filter(item =>
      !["private_message", "discussion_message", "discussion_post_link"].includes(item.type)
    );
    await saveState(state);
  }

  return {
    received_updates: updates.length,
    pruned_pending: prunedPending,
    next_offset: state.offset,
    known_channels: Object.keys(state.channels).length,
    queued_events: (state.inbox || []).filter(item => item.status === "pending").length,
    linked_discussion_messages: linkedDiscussionMessages,
    unlinked_discussion_messages: unlinkedDiscussionMessages,
    content_diagnostics: contentDiagnostics
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(await collectOnce()));
}
