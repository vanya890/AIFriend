import test from "node:test";
import assert from "node:assert/strict";
import { emptyState } from "../src/memory.js";
import { channelPostKey, linkAutomaticForward, resolveDiscussionThread } from "../src/threads.js";

function automaticForward(overrides = {}) {
  return {
    chat: { id: -100200, title: "Channel discussion" },
    message_id: 700,
    is_automatic_forward: true,
    forward_origin: {
      type: "channel",
      chat: { id: -100100, title: "Channel" },
      message_id: 42
    },
    ...overrides
  };
}

test("links an automatic discussion forward to one canonical channel post", () => {
  const state = emptyState();
  const link = linkAutomaticForward(state, automaticForward());
  assert.deepEqual(link, {
    channel_id: -100100,
    channel_post_id: 42,
    discussion_chat_id: -100200,
    discussion_root_id: 700,
    post_key: "-100100:42"
  });
  assert.equal(state.posts[channelPostKey(-100100, 42)].discussion_root_id, 700);
  assert.deepEqual(state.discussions["-100200"].message_links["700"], link);
});

test("maps direct and nested comments to the same channel post", () => {
  const state = emptyState();
  linkAutomaticForward(state, automaticForward());

  const first = resolveDiscussionThread(state, {
    chat: { id: -100200 },
    message_id: 701,
    reply_to_message: { message_id: 700 }
  });
  assert.equal(first.post_key, "-100100:42");
  assert.equal(first.discussion_root_id, 700);
  assert.equal(first.parent_message_id, 700);

  const nested = resolveDiscussionThread(state, {
    chat: { id: -100200 },
    message_id: 702,
    reply_to_message: { message_id: 701 }
  });
  assert.equal(nested.post_key, "-100100:42");
  assert.equal(nested.discussion_root_id, 700);
  assert.equal(nested.parent_message_id, 701);
});

test("uses a known message_thread_id when the direct parent is unavailable", () => {
  const state = emptyState();
  linkAutomaticForward(state, automaticForward());
  const resolved = resolveDiscussionThread(state, {
    chat: { id: -100200 },
    message_id: 703,
    message_thread_id: 700
  });
  assert.equal(resolved.post_key, "-100100:42");
  assert.equal(resolved.message_thread_id, 700);
});

test("resolves anonymous channel-authored messages when Telegram omits reply and thread metadata", () => {
  const state = emptyState();
  linkAutomaticForward(state, automaticForward());
  const resolved = resolveDiscussionThread(state, {
    chat: { id: -100200 },
    message_id: 704,
    sender_chat: { id: -100100, type: "channel" },
    photo: [{}],
    caption: "Тест 10"
  });
  assert.equal(resolved.post_key, "-100100:42");
  assert.equal(resolved.discussion_root_id, 700);
  assert.equal(state.discussions["-100200"].message_links["704"].post_key, "-100100:42");
});

test("does not guess between multiple posts from the same channel", () => {
  const state = emptyState();
  linkAutomaticForward(state, automaticForward());
  linkAutomaticForward(state, automaticForward({ message_id: 800, forward_origin: {
    type: "channel",
    chat: { id: -100100, title: "Channel" },
    message_id: 43
  } }));
  const resolved = resolveDiscussionThread(state, {
    chat: { id: -100200 },
    message_id: 801,
    sender_chat: { id: -100100, type: "channel" }
  });
  assert.equal(resolved, null);
});

test("does not associate unrelated discussion-group messages with a channel post", () => {
  const state = emptyState();
  linkAutomaticForward(state, automaticForward());
  const resolved = resolveDiscussionThread(state, {
    chat: { id: -100200 },
    message_id: 802,
    reply_to_message: { message_id: 9999 }
  });
  assert.equal(resolved, null);
});

test("can recover a thread link from an embedded automatic-forward parent", () => {
  const state = emptyState();
  const resolved = resolveDiscussionThread(state, {
    chat: { id: -100200 },
    message_id: 803,
    reply_to_message: automaticForward()
  });
  assert.equal(resolved.post_key, "-100100:42");
  assert.equal(state.posts["-100100:42"].discussion_root_id, 700);
});

test("repeated automatic forwards do not create duplicate post records or links", () => {
  const state = emptyState();
  linkAutomaticForward(state, automaticForward());
  linkAutomaticForward(state, automaticForward({ message_id: 700 }));
  assert.equal(Object.keys(state.posts).length, 1);
  assert.equal(Object.keys(state.discussions["-100200"].message_links).length, 1);
});
