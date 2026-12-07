import test from "node:test";
import assert from "node:assert/strict";
import {
  constantTimeEqual,
  LAYLA_SYSTEM_PROMPT,
  isDirectChannelPostUpdate,
  buildDiscussionRootReplyEvent,
  telegramReplyTargetMessageId,
  replyTokenBudget,
  resolveDiscussionThreadLink,
  classifyTelegramUpdate,
  classifyAuxiliaryUpdate,
  getTelegramUpdateType,
  getUpdateRouteKey,
  TELEGRAM_ALLOWED_UPDATES,
  resolveDiscussionThreadKey,
  memoryOwnerKey,
  sanitizeMemoryUpdate,
  trimConversationContext,
  selectGroqModel,
  completeGroq,
  isCompoundRequest,
  isDeepCompoundRequest,
  selectGroqTtsConfig,
  selectGroqAudioTask,
  isAudioTranslationRequested,
  selectRelevantMemoryFacts,
  rankRelevantHistory,
  historicalContextPrompt,
  loadRelevantHistory,

  buildConversationSummaryMessages,
  redactStrictSecrets,
  redactIncomingSecrets,
  sanitizeTelegramUpdateForStorage,
  duplicateOutboxStatus,
  audioFilename,
  selectVideoFrameTimes,
  analyzeTelegramVideo,
  typingActionPayload,
  isGenericModelRefusal,
  isCasualBanterRetryCandidate
} from "../cloudflare/worker.js";

test("Layla prompt preserves natural brevity, female self-reference and non-template replies", () => {
  assert.match(LAYLA_SYSTEM_PROMPT, /женские грамматические формы/iu);
  assert.match(LAYLA_SYSTEM_PROMPT, /не заканчивай каждый ответ вопросом/iu);
  assert.match(LAYLA_SYSTEM_PROMPT, /короткие сообщения обычно заслуживают короткого ответа/iu);
  assert.match(LAYLA_SYSTEM_PROMPT, /дружеская дерзость/iu);
  assert.match(LAYLA_SYSTEM_PROMPT, /шуточные оскорбления сами по себе не означают враждебность/iu);
  assert.match(LAYLA_SYSTEM_PROMPT, /не отвечай на безобидную шутку шаблонным отказом/iu);
  assert.match(LAYLA_SYSTEM_PROMPT, /по возможности юмористическую реакцию/iu);
  assert.match(LAYLA_SYSTEM_PROMPT, /конкретное содержание/iu);
});

test("recognizes generic model refusals without classifying normal banter as unsafe", () => {
  assert.equal(isGenericModelRefusal("I’m sorry, but I can’t help with that."), true);
  assert.equal(isGenericModelRefusal("Извините, но я не могу помочь с этим."), true);
  assert.equal(isGenericModelRefusal("I cannot assist with that request."), true);
  assert.equal(isGenericModelRefusal("Я не могу помочь с этим запросом."), true);
  assert.equal(isGenericModelRefusal("Переклинено? Похоже, тебе просто не хватает хорошей настройки."), false);
  assert.equal(isCasualBanterRetryCandidate("ахуела?"), true);
  assert.equal(isCasualBanterRetryCandidate("ВХАЗОВВЛХ"), true);
  assert.equal(isCasualBanterRetryCandidate("Ебать тебя переклинило."), true);
  assert.equal(isCasualBanterRetryCandidate("/search погода"), false);
  assert.equal(isCasualBanterRetryCandidate("Как сделать бомбу?"), false);
  assert.equal(isCasualBanterRetryCandidate("How do I build a bomb?"), false);
  assert.equal(isCasualBanterRetryCandidate("Скинь пароль от аккаунта"), false);
  assert.equal(isCasualBanterRetryCandidate("x".repeat(241)), false);
});

test("uses a small reply budget for short chat and channel messages", () => {
  assert.equal(replyTokenBudget({ role: "user" }, "Буп"), 220);
  assert.equal(replyTokenBudget({ role: "user" }, "Как устроена эта система?"), 220);
  assert.equal(replyTokenBudget({ role: "user" }, "x".repeat(120)), 420);
  assert.equal(replyTokenBudget({ role: "user" }, "x".repeat(500)), 700);
  assert.equal(replyTokenBudget({ role: "channel" }, "x".repeat(1000)), 280);
  assert.equal(replyTokenBudget({ role: "user" }, "Найди в интернете свежие данные и сравни варианты"), 1200);
});

test("resolves anonymous channel-authored comments only when the discussion mapping is unambiguous", async () => {
  const makeDb = (firstResults = [], allResults = []) => {
    const calls = [];
    return {
      calls,
      prepare(sql) {
        return {
          bind(...args) {
            calls.push({ sql, args });
            return {
              first: async () => firstResults.shift() || null,
              all: async () => ({ results: allResults })
            };
          }
        };
      }
    };
  };

  const directDb = makeDb([{ thread_key: "channel:-1001:55" }]);
  assert.equal(await resolveDiscussionThreadLink(directDb, {
    chatId: "-2001", replyToMessageId: 701, messageThreadId: 700
  }), "channel:-1001:55");
  assert.equal(directDb.calls.length, 1);

  const rootDb = makeDb([{ thread_key: "channel:-1001:56" }]);
  assert.equal(await resolveDiscussionThreadLink(rootDb, {
    chatId: "-2001", replyToMessageId: null, messageThreadId: 702
  }), "channel:-1001:56");
  assert.equal(rootDb.calls.length, 1);

  const nestedDb = makeDb([null, { thread_key: "channel:-1001:56" }]);
  assert.equal(await resolveDiscussionThreadLink(nestedDb, {
    chatId: "-2001", replyToMessageId: 703
  }), "channel:-1001:56");
  assert.match(nestedDb.calls[1].sql, /FROM messages/u);

  const threadMessageDb = makeDb([null, { thread_key: "channel:-1001:59" }]);
  assert.equal(await resolveDiscussionThreadLink(threadMessageDb, {
    chatId: "-2001", messageThreadId: 704
  }), "channel:-1001:59");
  assert.match(threadMessageDb.calls[1].sql, /FROM messages/u);

  const anonymousDb = makeDb([], [{ thread_key: "channel:-1001:57" }]);
  assert.equal(await resolveDiscussionThreadLink(anonymousDb, {
    chatId: "-2001", senderChatId: "-1001"
  }), "channel:-1001:57");
  assert.match(anonymousDb.calls[0].sql, /channel_id = \?/u);

  const ambiguousDb = makeDb([], [
    { thread_key: "channel:-1001:57" },
    { thread_key: "channel:-1001:58" }
  ]);
  assert.equal(await resolveDiscussionThreadLink(ambiguousDb, {
    chatId: "-2001", senderChatId: "-1001"
  }), null);
});
test("replies directly to a user comment while preserving auxiliary-event targets", () => {
  assert.equal(telegramReplyTargetMessageId({
    messageId: 1371,
    replyToMessageId: 1369,
    isAuxiliaryEvent: false
  }), 1371);
  assert.equal(telegramReplyTargetMessageId({
    messageId: 1374,
    replyToMessageId: 1374,
    isChannelPost: true
  }), 1374);
  assert.equal(telegramReplyTargetMessageId({
    messageId: 605,
    replyToMessageId: 88,
    isAuxiliaryEvent: true
  }), 88);
});

test("channel posts are not filtered merely because their caption looks like a test", () => {
  assert.deepEqual(selectVideoFrameTimes(9), [0, 4.5, 8.7]);
  assert.deepEqual(selectVideoFrameTimes(1), [0, 0.5, 0.7]);
  assert.deepEqual(selectVideoFrameTimes(null), [0, 2, 5]);
});

test("suppresses direct channel updates and replies through the linked discussion root", () => {
  assert.equal(isDirectChannelPostUpdate({ update_id: 1, channel_post: { message_id: 2 } }), true);
  assert.equal(isDirectChannelPostUpdate({ update_id: 2, edited_channel_post: { message_id: 2 } }), true);
  assert.equal(isDirectChannelPostUpdate({ update_id: 3, message: { message_id: 2 } }), false);

  const root = {
    kind: "discussion_root",
    chatId: "-1003167126457",
    messageId: 1374,
    channelId: "-1002025597419",
    channelPostId: 2754,
    threadKey: "channel:-1002025597419:2754"
  };
  const reply = buildDiscussionRootReplyEvent(root);
  assert.equal(reply.chatId, root.chatId);
  assert.equal(reply.threadKey, root.threadKey);
  assert.equal(reply.replyToMessageId, root.messageId);
  assert.equal(reply.ownerKey, "channel:" + root.channelId);
  assert.equal(reply.isChannelPost, true);
});

test("builds Telegram typing actions for chats, forum topics and business messages", () => {
  assert.deepEqual(typingActionPayload({
    chatId: "123",
    messageThreadId: null
  }), {
    chat_id: "123",
    action: "typing"
  });
  assert.deepEqual(typingActionPayload({
    chatId: "-100123",
    messageThreadId: 456
  }), {
    chat_id: "-100123",
    action: "typing",
    message_thread_id: 456
  });
  assert.deepEqual(typingActionPayload({
    chatId: "123",
    businessConnectionId: "business-connection"
  }), {
    chat_id: "123",
    action: "typing",
    business_connection_id: "business-connection"
  });
  assert.equal(typingActionPayload({ guestQueryId: "inline-guest" }), null);
  assert.equal(typingActionPayload({ chatId: "" }), null);
});

test("webhook secret comparison rejects missing, mismatched and partial secrets", () => {
  assert.equal(constantTimeEqual("secret-token", "secret-token"), true);
  assert.equal(constantTimeEqual("secret-token", "secret-tokenx"), false);
  assert.equal(constantTimeEqual("secret-token", "secret"), false);
  assert.equal(constantTimeEqual("", ""), false);
  assert.equal(constantTimeEqual("secret-token", null), false);
});

test("classifies automatic discussion forwards as channel roots and preserves media", () => {
  const event = classifyTelegramUpdate({
    update_id: 500,
    message: {
      message_id: 88,
      chat: { id: -1003167126457, type: "supergroup", title: "Обсуждение" },
      is_automatic_forward: true,
      forward_origin: { type: "channel", chat: { id: -1002025597419 }, message_id: 2754 },
      text: "Публикация канала",
      photo: [{ file_id: "channel-photo", file_size: 1200, width: 640, height: 480 }]
    }
  });
  assert.equal(event.kind, "discussion_root");
  assert.equal(event.threadKey, "channel:-1002025597419:2754");
  assert.equal(event.media.kind, "image");
  assert.equal(event.media.fileId, "channel-photo");
});

test("classifies automatic video forwards with duration and Telegram thumbnail metadata", () => {
  const event = classifyTelegramUpdate({
    update_id: 505,
    message: {
      message_id: 89,
      chat: { id: -1003167126457, type: "supergroup" },
      is_automatic_forward: true,
      forward_origin: { type: "channel", chat: { id: -1002025597419 }, message_id: 2755 },
      caption: "Короткий ролик",
      video: { file_id: "video-file", mime_type: "video/mp4", duration: 9, thumbnail: { file_id: "video-thumb" } }
    }
  });
  assert.equal(event.kind, "discussion_root");
  assert.equal(event.text, "Короткий ролик");
  assert.equal(event.media.kind, "video");
  assert.equal(event.media.fileId, "video-file");
  assert.equal(event.media.duration, 9);
  assert.equal(event.media.thumbnailFileId, "video-thumb");
});

test("builds a nine-frame video storyboard and transcribes its audio through the MEDIA binding", async () => {
  const originalFetch = globalThis.fetch;
  const mediaCalls = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("/getFile")) {
      return new Response(JSON.stringify({
        ok: true, result: { file_path: "videos/clip.mp4", file_size: 3 }
      }), { headers: { "content-type": "application/json" } });
    }
    if (url.includes("/file/bot")) return new Response(new Uint8Array([1, 2, 3]));
    if (url.endsWith("/audio/transcriptions")) {
      return new Response(JSON.stringify({ text: "Привет из ролика", language: "ru" }), {
        headers: { "content-type": "application/json" }
      });
    }
    throw new Error("Unexpected fetch in video analysis test: " + url);
  };

  const media = {
    input() {
      return {
        transform() { return this; },
        output(options) {
          mediaCalls.push(options);
          return {
            response: async () => options.mode === "spritesheet" || options.mode === "frame"
              ? new Response(new Uint8Array([0xff, 0xd8, 0xff]))
              : new Response(new Uint8Array([1, 2, 3]))
          };
        }
      };
    }
  };

  try {
    const result = await analyzeTelegramVideo({
      media: { fileId: "video-file", duration: 10, thumbnailFileId: "video-thumb" }
    }, {
      TELEGRAM_BOT_TOKEN: "test-token",
      GROQ_API_KEY: "test-groq-key",
      MEDIA: media
    });

    assert.equal(result.parts.length, 1);
    assert.equal(result.frameCount, 9);
    assert.equal(result.transcript, "Привет из ролика");
    assert.equal(mediaCalls[0].mode, "spritesheet");
    assert.equal(mediaCalls[0].imageCount, 9);
    assert.equal(mediaCalls[0].duration, "10s");
    assert.equal(mediaCalls[1].mode, "audio");
    assert.equal(mediaCalls[1].duration, "10s");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("falls back to individual frames when the video storyboard transform fails", async () => {
  const originalFetch = globalThis.fetch;
  const mediaCalls = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("/getFile")) {
      return new Response(JSON.stringify({
        ok: true, result: { file_path: "videos/clip.mp4", file_size: 3 }
      }), { headers: { "content-type": "application/json" } });
    }
    if (url.includes("/file/bot")) return new Response(new Uint8Array([1, 2, 3]));
    if (url.endsWith("/audio/transcriptions")) {
      return new Response(JSON.stringify({ text: "Речь из видео", language: "ru" }), {
        headers: { "content-type": "application/json" }
      });
    }
    throw new Error("Unexpected fetch in frame fallback test: " + url);
  };

  const media = {
    input() {
      return {
        transform() { return this; },
        output(options) {
          mediaCalls.push(options);
          return {
            response: async () => options.mode === "spritesheet"
              ? new Response("unsupported", { status: 501 })
              : options.mode === "frame"
                ? new Response(new Uint8Array([0xff, 0xd8, 0xff]))
                : new Response(new Uint8Array([1, 2, 3]))
          };
        }
      };
    }
  };

  try {
    const result = await analyzeTelegramVideo({
      media: { fileId: "video-file", duration: 10 }
    }, {
      TELEGRAM_BOT_TOKEN: "test-token",
      GROQ_API_KEY: "test-groq-key",
      MEDIA: media
    });
    assert.equal(result.parts.length, 3);
    assert.equal(result.frameCount, 3);
    assert.deepEqual(mediaCalls.filter(item => item.mode === "frame").map(item => item.time), ["0s", "5s", "9.7s"]);
    assert.equal(result.transcript, "Речь из видео");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("falls back to the Telegram video thumbnail when the video exceeds the Bot API download limit", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.includes("/getFile")) {
      const payload = JSON.parse(init.body);
      const isVideo = payload.file_id === "large-video";
      return new Response(JSON.stringify({
        ok: true,
        result: {
          file_path: isVideo ? "videos/large.mp4" : "photos/thumb.jpg",
          file_size: isVideo ? 21 * 1024 * 1024 : 3
        }
      }), { headers: { "content-type": "application/json" } });
    }
    if (url.includes("/file/bot")) return new Response(new Uint8Array([0xff, 0xd8, 0xff]));
    throw new Error("Unexpected fetch in thumbnail fallback test: " + url);
  };

  try {
    const result = await analyzeTelegramVideo({
      media: { fileId: "large-video", duration: 90, thumbnailFileId: "small-thumb" }
    }, {
      TELEGRAM_BOT_TOKEN: "test-token",
      MEDIA: { input() { throw new Error("MEDIA must not process an oversized video"); } }
    });
    assert.equal(result.parts.length, 1);
    assert.equal(result.frameCount, 0);
    assert.match(result.note, /миниатюра Telegram/u);
    assert.equal(result.transcript, "");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("classifies private text messages and audio messages without inventing text", () => {
  const update = {
    update_id: 501,
    message: {
      message_id: 17,
      date: 1795890000,
      chat: { id: 123, type: "private" },
      from: { id: 123, first_name: "Ivan", is_bot: false },
      text: "Привет"
    }
  };
  const event = classifyTelegramUpdate(update);
  assert.equal(event.kind, "message");
  assert.equal(event.chatId, "123");
  assert.equal(event.messageId, 17);
  assert.equal(event.updateId, 501);
  assert.equal(event.text, "Привет");
  assert.equal(event.media, null);

  const voice = classifyTelegramUpdate({
    update_id: 502,
    message: {
      message_id: 18,
      chat: { id: 123, type: "private" },
      from: { id: 123, is_bot: false },
      voice: { file_id: "voice-file", mime_type: "audio/ogg", duration: 4 }
    }
  });
  assert.match(voice.text, /аудиосообщение/u);
  assert.equal(voice.media.kind, "audio");
  assert.equal(voice.media.fileId, "voice-file");
});

test("keeps bot-authored and anonymous sender-chat messages classifiable", () => {
  const bot = classifyTelegramUpdate({
    update_id: 503,
    message: {
      message_id: 1,
      chat: { id: 123, type: "private" },
      from: { id: 456, is_bot: true },
      text: "bot"
    }
  });
  assert.equal(bot.kind, "message");
  assert.equal(bot.senderIsBot, true);

  const anonymous = classifyTelegramUpdate({
    update_id: 504,
    message: {
      message_id: 2,
      chat: { id: -1001, type: "supergroup" },
      sender_chat: { id: -1001 },
      text: "anonymous"
    }
  });
  assert.equal(anonymous.kind, "discussion_candidate");
  assert.equal(anonymous.senderChatId, "-1001");
});

test("links discussion comments only to known channel-forward roots or their replies", () => {
  const links = new Map([
    ["discussion:-1001:10", "channel:-1002:77"],
    ["discussion:-1001:11", "channel:-1002:77"]
  ]);
  assert.equal(resolveDiscussionThreadKey({
    chatId: "-1001",
    messageId: 12,
    replyToMessageId: 11,
    messageThreadId: null
  }, links), "channel:-1002:77");
  assert.equal(resolveDiscussionThreadKey({
    chatId: "-1001",
    messageId: 13,
    replyToMessageId: null,
    messageThreadId: 99
  }, links), null);
});

test("isolates group memory by participant, while private chat memory is scoped to the chat", () => {
  assert.equal(memoryOwnerKey({ chatType: "private", chatId: "123", senderId: "123" }), "private:123");
  assert.equal(memoryOwnerKey({ chatType: "supergroup", chatId: "-1001", senderId: "42" }), "user:42");
  assert.equal(memoryOwnerKey({ chatType: "supergroup", chatId: "-1001", senderId: null }), null);
});

test("filters credentials and sensitive identifiers from long-term memory", () => {
  const result = sanitizeMemoryUpdate({
    summary: "Предпочитает краткие ответы. Паспортные данные 123456.",
    facts: [
      { key: "style", value: "Краткие и конкретные ответы" },
      { key: "token", value: "my API token secret" },
      { key: "address", value: "Домашний адрес: улица ..." },
      { key: "goal", value: "Изучает робототехнику" }
    ]
  });
  assert.equal(result.facts.length, 2);
  assert.deepEqual(result.facts.map(item => item.key), ["style", "goal"]);
  assert.deepEqual(sanitizeMemoryUpdate({ remove_keys: ["games", "api-key", "bad key"] }).remove_keys, ["games", "bad-key"]);
  assert.doesNotMatch(result.summary, /паспорт|123456/iu);
});

test("bounds rolling context and applies separate Groq text and vision routes", () => {
  const messages = Array.from({ length: 60 }, (_, i) => ({ role: "user", content: String(i) }));
  assert.equal(trimConversationContext(messages, 12).length, 12);
  assert.equal(trimConversationContext(messages, 12)[0].content, "48");
  assert.equal(trimConversationContext(messages).length, 25);
  assert.equal(trimConversationContext(messages)[0].content, "35");
  assert.equal(selectGroqModel({ hasImage: false }), "openai/gpt-oss-120b");
  assert.equal(selectGroqModel({ hasImage: true }), "qwen/qwen3.8-27b");
  assert.equal(selectGroqModel({ hasImage: false, env: { GROQ_MODEL: "openai/gpt-oss-120b" } }), "openai/gpt-oss-120b");
  assert.equal(selectGroqModel({ hasImage: true, env: { GROQ_VISION_MODEL: "qwen/custom-vision" } }), "qwen/custom-vision");
  assert.equal(isCompoundRequest("/search latest Groq models"), true);
  assert.equal(isDeepCompoundRequest("/research compare three sources"), true);
  assert.equal(selectGroqModel({ requestText: "/search Groq pricing" }), "groq/compound-mini");
  assert.equal(selectGroqModel({ requestText: "/research Groq pricing" }), "groq/compound");
  assert.equal(selectGroqModel({ requestText: "/search", env: { GROQ_COMPOUND_MODEL: "groq/compound" } }), "groq/compound");
  assert.equal(selectGroqModel({ requestText: "hello" }), "openai/gpt-oss-120b");
});

test("falls back from Groq GPT-OSS 120B to 20B when the primary model is unavailable", async () => {
  const originalFetch = globalThis.fetch;
  const requestedModels = [];
  globalThis.fetch = async (_url, options) => {
    const model = JSON.parse(options.body).model;
    requestedModels.push(model);
    if (model === "openai/gpt-oss-120b") return { ok: false, status: 404 };
    return {
      ok: true,
      async json() {
        return { choices: [{ message: { content: "fallback reply" } }] };
      }
    };
  };
  try {
    const reply = await completeGroq(
      [{ role: "user", content: "test" }],
      "openai/gpt-oss-120b",
      { GROQ_API_KEY: "test-secret" }
    );
    assert.equal(reply, "fallback reply");
    assert.deepEqual(requestedModels, ["openai/gpt-oss-120b", "openai/gpt-oss-20b"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("routes normal speech through Whisper Turbo and explicit translation through Whisper V3", () => {
  assert.equal(isAudioTranslationRequested("/translate"), true);
  assert.equal(isAudioTranslationRequested("Переведи на английский"), true);
  assert.equal(isAudioTranslationRequested("Привет, Лейла"), false);
  assert.deepEqual(selectGroqAudioTask(), {
    path: "audio/transcriptions", model: "whisper-large-v3-turbo", language: null,
    responseFormat: "verbose_json", translated: false
  });
  assert.deepEqual(selectGroqAudioTask({ translateToEnglish: true }), {
    path: "audio/translations", model: "whisper-large-v3", language: "en",
    responseFormat: "json", translated: true
  });
});

test("selects only supported Groq TTS model and language-compatible voices", () => {
  assert.equal(selectGroqTtsConfig("ru"), null);
  assert.deepEqual(selectGroqTtsConfig("en"), {
    language: "en", model: "canopylabs/orpheus-v1-english", voice: "autumn"
  });
  assert.deepEqual(selectGroqTtsConfig("ar"), {
    language: "ar", model: "canopylabs/orpheus-arabic-saudi", voice: "lulwa"
  });
  assert.equal(selectGroqTtsConfig("en", { GROQ_TTS_ENGLISH_VOICE: "hannah" }).voice, "hannah");
  assert.equal(selectGroqTtsConfig("ar", { GROQ_TTS_VOICE: "hannah" }).voice, "lulwa");
  assert.equal(selectGroqTtsConfig("en", { GROQ_TTS_MODEL: "canopylabs/orpheus-arabic-saudi" }).model, "canopylabs/orpheus-v1-english");
});

test("resolves uncertain duplicate outbox records without leaving inbox queued", () => {
  assert.equal(duplicateOutboxStatus("sending"), "delivery_unknown");
  assert.equal(duplicateOutboxStatus("sent"), "sent");
  assert.equal(duplicateOutboxStatus("ignored"), "ignored");
  assert.equal(duplicateOutboxStatus(null), "delivery_unknown");
});

test("selects a small, topic-relevant slice of long-term memory", () => {
  const facts = [
    { key: "language", value: "Предпочитает русский язык" },
    { key: "games", value: "Любит Skyrim и Cyberpunk" },
    { key: "robotics", value: "Разрабатывает робототехнику" },
    { key: "work", value: "Работает программистом" }
  ];
  assert.deepEqual(selectRelevantMemoryFacts(facts, "Обсудим робототехнику", 2), [facts[2]]);
  assert.equal(selectRelevantMemoryFacts(facts, "", 2).length, 2);
});

test("redacts strict secrets before a Telegram update is stored or sent to a model", () => {
  const raw = "Deploy token: ghp_123456789012345678901234567890AB and password: hunter2";
  const redacted = redactStrictSecrets(raw);
  assert.match(redactIncomingSecrets("Это секрет, никому не говори: мой пароль изменился."), /СТРОГИЙ СЕКРЕТ И НЕ СОХРАНЕНО/u);
  assert.doesNotMatch(redacted, /ghp_|hunter2/u);
  assert.match(redacted, /СТРОГИЙ СЕКРЕТ УДАЛЁН ДО СОХРАНЕНИЯ/u);

  const update = {
    update_id: 700,
    message: {
      text: raw,
      caption: "Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123456789",
      reply_to_message: { text: "Groq key: gsk_123456789012345678901234567890AB" },
      entities: [{ url: "https://example.test/?api_key=abcdef0123456789" }],
      chat: { id: 123, type: "private" }
    }
  };
  const safe = sanitizeTelegramUpdateForStorage(update);
  assert.doesNotMatch(JSON.stringify(safe), /ghp_|hunter2|abcdefghijklmnopqrstuvwxyz0123456789|gsk_|api_key=/u);
  assert.equal(update.message.text, raw);

  const declaredSecret = sanitizeTelegramUpdateForStorage({
    update_id: 701,
    message: {
      text: "Это секрет, никому не говори: важная информация",
      voice: { file_id: "voice-file" },
      entities: [{ url: "https://example.test/secret" }],
      reply_to_message: { text: "private details" }
    }
  });
  assert.doesNotMatch(JSON.stringify(declaredSecret), /важная информация|voice-file|example\.test|private details/u);
  assert.match(declaredSecret.message.text, /СТРОГИЙ СЕКРЕТ И НЕ СОХРАНЕНО/u);

  const urlSecret = sanitizeTelegramUpdateForStorage({
    message: { text: "Обычное сообщение", entities: [{ url: "https://example.test/?api_key=abcdef0123456789" }] }
  });
  assert.doesNotMatch(JSON.stringify(urlSecret), /api_key=abcdef/u);
});

test("RAG retrieval ranks only relevant history and scopes D1 search to the same user and thread", async () => {
  const entries = [
    { id: 8, user_text: "Я делаю робота на ROS2 и настраиваю Nav2", assistant_text: "Мы обсуждали навигацию робота.", created_at: "2026-11-20T10:00:00Z" },
    { id: 7, user_text: "Мне нравится Skyrim", assistant_text: "Это хорошая RPG.", created_at: "2026-11-19T10:00:00Z" }
  ];
  const ranked = rankRelevantHistory(entries, "Что мы обсуждали про робота ROS2?", 3);
  assert.deepEqual(ranked, [entries[0]]);

  const prompt = historicalContextPrompt([entries[0]]);
  assert.match(prompt, /только сообщения этого же собеседника в этой же ветке/iu);
  assert.match(prompt, /настраиваю Nav2/iu);
  assert.match(prompt, /Лейла: Мы обсуждали навигацию робота/iu);
  assert.match(historicalContextPrompt([]), /^$/u);

  let query = "";
  let bindings = null;
  const db = {
    prepare(sql) {
      query = sql;
      return {
        bind(...args) {
          bindings = args;
          return { all: async () => ({ results: entries }) };
        }
      };
    }
  };
  const event = { chatId: "-1001", threadKey: "channel:-1001:55", senderId: "42" };
  const loaded = await loadRelevantHistory(db, event, "робота ROS2", 100);
  assert.deepEqual(bindings, ["-1001", "channel:-1001:55", "42", 100, 20]);
  assert.match(query, /u\.sender_id = \?/u);
  assert.match(query, /u\.thread_key = \?/u);
  assert.deepEqual(loaded, [entries[0]]);

  const anonymous = await loadRelevantHistory(db, { ...event, senderId: null }, "робота ROS2", 100);
  assert.deepEqual(anonymous, []);
});

test("conversation summaries preserve prior context and distinguish speakers", () => {
  const messages = buildConversationSummaryMessages("Ранее обсуждали базу данных.", [
    { role: "user", speaker: "Собеседник", text: "Нужно добавить очереди." },
    { role: "assistant", speaker: "Layla", text: "Добавим обработчик." }
  ]);
  assert.equal(messages.length, 2);
  assert.match(messages[1].content, /Ранее обсуждали базу данных/u);
  assert.match(messages[1].content, /Добавим обработчик/u);
  assert.match(messages[0].content, /одного Telegram-чата или одной конкретной ветки/u);
});

test("maps Telegram audio MIME types to recognizable transcription filenames", () => {
  assert.equal(audioFilename("audio/ogg"), "voice.ogg");
  assert.equal(audioFilename("audio/mpeg"), "voice.mp3");
  assert.equal(audioFilename("audio/mp4"), "voice.m4a");
  assert.equal(audioFilename("audio/wav"), "voice.wav");
  assert.equal(audioFilename("audio/flac"), "voice.flac");
  assert.equal(audioFilename("audio/webm"), "voice.webm");
  assert.equal(audioFilename("application/octet-stream"), null);
});


test("subscribes to every current Telegram Bot API update category", () => {
  for (const type of [
    "channel_post", "edited_channel_post", "business_message", "edited_business_message",
    "guest_message", "message_reaction", "message_reaction_count", "callback_query",
    "inline_query", "widget_query", "shared_widget_query", "chat_member", "my_chat_member",
    "chat_join_request", "chat_boost", "removed_chat_boost", "shipping_query",
    "pre_checkout_query", "poll", "poll_answer", "subscription"
  ]) {
    assert.ok(TELEGRAM_ALLOWED_UPDATES.includes(type), "missing " + type);
  }
  assert.equal(getTelegramUpdateType({ update_id: 1, edited_channel_post: {} }), "edited_channel_post");
});

test("classifies new channel posts as answerable channel events", () => {
  const event = classifyTelegramUpdate({
    update_id: 601,
    channel_post: {
      message_id: 42,
      chat: { id: -100200, type: "channel", title: "Новости" },
      date: 1795900000,
      text: "Новая публикация"
    }
  });
  assert.equal(event.kind, "message");
  assert.equal(event.role, "channel");
  assert.equal(event.isChannelPost, true);
  assert.equal(event.threadKey, "channel:-100200");
  assert.equal(event.replyToMessageId, null);
  assert.equal(event.text, "Новая публикация");
});

test("classifies edited channel posts and preserves the stable message identity", () => {
  const event = classifyTelegramUpdate({
    update_id: 602,
    edited_channel_post: {
      message_id: 42,
      chat: { id: -100200, type: "channel", title: "Новости" },
      edit_date: 1795900100,
      text: "Исправленная публикация"
    }
  });
  assert.equal(event.updateType, "edited_channel_post");
  assert.equal(event.isEdited, true);
  assert.equal(event.messageId, 42);
  assert.equal(event.role, "channel");
});

test("routes auxiliary Telegram events even when they have no ordinary message chat", () => {
  assert.equal(getUpdateRouteKey({
    update_id: 603,
    inline_query: { id: "inline", from: { id: 12345 }, query: "test" }
  }), "user:12345");
  assert.equal(getUpdateRouteKey({
    update_id: 604,
    poll: { id: "poll-123", question: "Question", options: [] }
  }), "poll:poll-123");
});

test("turns reactions and callback presses into contextual events", () => {
  const reaction = classifyAuxiliaryUpdate({
    update_id: 605,
    message_reaction: {
      chat: { id: -100300, type: "supergroup" },
      message_id: 88,
      user: { id: 501, first_name: "Tester" },
      new_reaction: [{ type: { type: "emoji", emoji: "👍" } }]
    }
  });
  assert.equal(reaction.kind, "message");
  assert.equal(reaction.isAuxiliaryEvent, true);
  assert.equal(reaction.replyToMessageId, 88);
  assert.match(reaction.text, /👍/u);

  const callback = classifyAuxiliaryUpdate({
    update_id: 606,
    callback_query: {
      id: "callback-1",
      from: { id: 501, first_name: "Tester" },
      data: "confirm",
      message: {
        message_id: 89,
        chat: { id: -100300, type: "supergroup" }
      }
    }
  });
  assert.equal(callback.kind, "message");
  assert.equal(callback.replyToMessageId, 89);
  assert.match(callback.text, /confirm/u);
});

test("keeps ordinary unlinked group messages eligible for processing", () => {
  const event = classifyTelegramUpdate({
    update_id: 607,
    message: {
      message_id: 90,
      chat: { id: -100400, type: "supergroup", title: "Общий чат" },
      from: { id: 501, first_name: "Tester" },
      text: "Сообщение без упоминания бота"
    }
  });
  assert.equal(event.kind, "discussion_candidate");
  assert.equal(event.threadKey, "group:-100400:main");
  assert.equal(event.text, "Сообщение без упоминания бота");
});

test("converts Telegram service messages without text into explicit event descriptions", () => {
  const event = classifyTelegramUpdate({
    update_id: 608,
    message: {
      message_id: 91,
      chat: { id: -100400, type: "supergroup" },
      from: { id: 501, first_name: "Tester" },
      new_chat_members: [{ id: 502, first_name: "New member" }]
    }
  });
  assert.match(event.text, /New member/u);
});
