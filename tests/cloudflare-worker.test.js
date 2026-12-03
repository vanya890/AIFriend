import test from "node:test";
import assert from "node:assert/strict";
import {
  constantTimeEqual,
  LAYLA_SYSTEM_PROMPT,
  isDirectChannelPostUpdate,
  buildDiscussionRootReplyEvent,
  isNonSubstantiveChannelPost,
  classifyTelegramUpdate,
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
  sanitizeSharedMemoryUpdate,
  buildConversationSummaryMessages,
  redactStrictSecrets,
  redactIncomingSecrets,
  sanitizeTelegramUpdateForStorage,
  duplicateOutboxStatus,
  audioFilename
} from "../cloudflare/worker.js";

test("Layla prompt preserves natural brevity, female self-reference and non-template replies", () => {
  assert.match(LAYLA_SYSTEM_PROMPT, /женские грамматические формы/iu);
  assert.match(LAYLA_SYSTEM_PROMPT, /не заканчивай каждый ответ вопросом/iu);
  assert.match(LAYLA_SYSTEM_PROMPT, /короткие сообщения обычно заслуживают короткого ответа/iu);
  assert.match(LAYLA_SYSTEM_PROMPT, /конкретное содержание/iu);
});

test("suppresses empty channel test posts before spending a Groq request", () => {
  for (const text of ["Тест", "проверка", "TEST!", "Бот-тест…"]) {
    assert.equal(isNonSubstantiveChannelPost(text), true);
  }
  for (const text of ["Интересный факт о росте", "Тестирование новой модели: результаты", "проверка связи с сервером"]) {
    assert.equal(isNonSubstantiveChannelPost(text), false);
  }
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
  assert.equal(voice.text, "");
  assert.equal(voice.media.kind, "audio");
  assert.equal(voice.media.fileId, "voice-file");
});

test("ignores bots and anonymous sender-chat messages", () => {
  const bot = classifyTelegramUpdate({
    update_id: 503,
    message: {
      message_id: 1,
      chat: { id: 123, type: "private" },
      from: { id: 456, is_bot: true },
      text: "bot"
    }
  });
  assert.equal(bot.kind, "ignore");

  const anonymous = classifyTelegramUpdate({
    update_id: 504,
    message: {
      message_id: 2,
      chat: { id: -1001, type: "supergroup" },
      sender_chat: { id: -1001 },
      text: "anonymous"
    }
  });
  assert.equal(anonymous.kind, "ignore");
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

test("global shared memory rejects individual user data and conversation summaries retain history structure", () => {
  const memory = sanitizeSharedMemoryUpdate({
    summary: "Пользователь предпочитает определённый стиль ответов.",
    facts: [
      { key: "general-robotics", value: "Современные роботы используют датчики и планирование." },
      { key: "shared-user-style", value: "Иван любит короткие ответы." },
      { key: "general-secret", value: "API token abcdef" }
    ]
  });
  assert.equal(memory.summary, "");
  assert.deepEqual(memory.facts, [
    { key: "general-robotics", value: "Современные роботы используют датчики и планирование." }
  ]);
  const messages = buildConversationSummaryMessages("Ранее обсуждали базу данных.", [
    { role: "user", speaker: "Иван", text: "Нужно добавить очереди." },
    { role: "assistant", speaker: "Layla", text: "Добавим обработчик." }
  ]);
  assert.equal(messages.length, 2);
  assert.match(messages[1].content, /Ранее обсуждали базу данных/u);
  assert.match(messages[1].content, /Добавим обработчик/u);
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
