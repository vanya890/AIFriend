import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  buildGroqMessages,
  buildMediaParts,
  callGroq,
  transcribeAudioFile,
  isAudioTranslationRequested,
  isCompoundRequest,
  isDeepCompoundRequest,
  selectGroqModel,
  generateSpeechFile,
  SYSTEM_PROMPT,
  hasReplyToMessage,
  isEligibleGroqEvent,
  makeGroqCommandId,
  prepareGroqCommands,
  selectRepresentativeFrameFiles,
  selectGroqContextEntries,
  maybeConsolidateConversationSummary,
  buildConversationSummaryMessages
} from "../src/groq-worker.js";

function privateEvent(overrides = {}) {
  return {
    update_id: 501,
    event_id: "telegram:123:77",
    chat_id: 123,
    message_id: 77,
    type: "private_message",
    role: "user",
    groq_eligible: true,
    text: "Привет",
    content_type: "text",
    sender: { display_name: "Пользователь", username: "tester" },
    ...overrides
  };
}

test("only newly collected private messages and group discussion comments enter Groq processing", () => {
  assert.equal(isEligibleGroqEvent(privateEvent()), true);
  assert.equal(isEligibleGroqEvent(privateEvent({ groq_eligible: undefined })), false);
  assert.equal(isEligibleGroqEvent(privateEvent({ type: "channel_post" })), false);
  assert.equal(isEligibleGroqEvent(privateEvent({
    type: "discussion_message",
    sender: { display_name: "Channel", sender_chat: { type: "channel" } }
  })), false);
  assert.equal(isEligibleGroqEvent(privateEvent({
    sender: { display_name: "Anonymous admin", sender_chat: { type: "supergroup" } }
  })), false);
  assert.equal(isEligibleGroqEvent(privateEvent({
    sender: { display_name: "Bot", is_bot: true }
  })), false);
});

test("Groq command IDs are deterministic and Telegram-update based", () => {
  assert.equal(makeGroqCommandId(privateEvent()), "tg-501");
  assert.throws(() => makeGroqCommandId(privateEvent({ update_id: -1 })), /update_id/);
});

test("selects at most three representative video frames in chronological order", () => {
  assert.deepEqual(selectRepresentativeFrameFiles(["a.jpg", "b.jpg"]), ["a.jpg", "b.jpg"]);
  assert.deepEqual(selectRepresentativeFrameFiles([
    "1.jpg", "2.jpg", "3.jpg", "4.jpg", "5.jpg", "6.jpg", "7.jpg", "8.jpg"
  ]), ["1.jpg", "4.jpg", "8.jpg"]);
});

test("attaches image data from a safe local filename", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "aifriend-groq-media-"));
  try {
    await fs.writeFile(path.join(directory, "frame.jpg"), Buffer.from("test-image"));
    const event = privateEvent({
      media: { status: "available", path: "frame.jpg", media_type: "photo" }
    });
    const parts = await buildMediaParts(event, directory);
    assert.equal(parts.length, 1);
    assert.equal(parts[0].type, "image_url");
    assert.match(parts[0].image_url.url, /^data:image\/jpeg;base64,/);
    assert.deepEqual(await buildMediaParts(privateEvent({
      media: { status: "available", path: "../outside.jpg" }
    }), directory), []);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("builds isolated chat history and attaches media only to the current event", () => {
  const event = privateEvent();
  const context = {
    messages: [
      { role: "user", event_id: "old", message_id: 1, text: "Старое сообщение", sender: { display_name: "Другой" } },
      event
    ]
  };
  const media = [{ type: "image_url", image_url: { url: "data:image/jpeg;base64,abc" } }];
  const messages = buildGroqMessages(context, event, media);
  assert.equal(messages[0].role, "system");
  assert.equal(messages[1].role, "user");
  assert.match(messages[1].content, /Старое сообщение/);
  assert.equal(messages[2].content.length, 2);
  assert.equal(messages[2].content[1].type, "image_url");
});

test("summarizes older thread messages while preserving the newest 25 in the live context", async () => {
  const chat = { messages: [], summaries: {} };
  for (let id = 1; id <= 50; id++) {
    chat.messages.push({
      role: id % 2 === 0 ? "assistant" : "user",
      message_id: id,
      update_id: id,
      text: "Сообщение " + id,
      sender: { display_name: "Пользователь" }
    });
  }
  const event = privateEvent({
    update_id: 50,
    event_id: "telegram:123:50",
    message_id: 50,
    text: "Сообщение 50"
  });
  let requested;
  const summary = await maybeConsolidateConversationSummary(event, chat, {
    apiKey: "test-secret",
    fetchImpl: async (_url, options) => {
      requested = JSON.parse(options.body);
      return {
        ok: true,
        async json() {
          return { choices: [{ message: { content: JSON.stringify({
            summary: "Ранее обсудили настройку бота и договорились об очередях."
          }) } }] };
        }
      };
    }
  });

  assert.equal(requested.model, "openai/gpt-oss-20b");
  assert.match(requested.messages[1].content, /Сообщение 20/u);
  assert.doesNotMatch(requested.messages[1].content, /Сообщение 21/u);
  assert.equal(summary, "Ранее обсудили настройку бота и договорились об очередях.");
  assert.equal(chat.summaries.private.last_message_id, 20);

  const structured = buildConversationSummaryMessages("Предыстория", [
    { role: "user", text: "Новый факт" }
  ]);
  assert.match(structured[1].content, /Предыстория/u);
  assert.match(structured[1].content, /Новый факт/u);
});

test("keeps image-only current messages in the multimodal prompt", () => {
  const event = privateEvent({
    text: null,
    content_type: "photo",
    media: { status: "available", path: "photo.jpg", media_type: "photo" }
  });
  const context = {
    messages: [{ ...event, event_id: event.event_id }]
  };
  const media = [{ type: "image_url", image_url: { url: "data:image/jpeg;base64,abc" } }];
  const messages = buildGroqMessages(context, event, media);
  assert.equal(messages.length, 2);
  assert.equal(messages[1].content[1].type, "image_url");
});

test("detects an earlier bot reply to the same Telegram message", () => {
  assert.equal(hasReplyToMessage({
    messages: [{ role: "assistant", reply_to_message_id: 77 }]
  }, 77), true);
  assert.equal(hasReplyToMessage({
    messages: [{ role: "assistant", reply_to_message_id: 78 }]
  }, 77), false);
});

test("calls the OpenAI-compatible Groq Chat Completions endpoint", async () => {
  let request;
  const result = await callGroq([{ role: "user", content: "Hello" }], {
    apiKey: "test-secret",
    model: "openai/gpt-oss-120b",
    fetchImpl: async (url, options) => {
      request = { url, options };
      return {
        ok: true,
        async json() {
          return { choices: [{ message: { content: "Hello back" } }] };
        }
      };
    }
  });
  assert.equal(result, "Hello back");
  assert.equal(request.url, "https://api.groq.com/openai/v1/chat/completions");
  assert.equal(request.options.headers.authorization, "Bearer test-secret");
  assert.equal(JSON.parse(request.options.body).model, "openai/gpt-oss-120b");
  assert.equal(JSON.parse(request.options.body).temperature, 0.7);
});

test("falls back from GPT-OSS 120B to 20B when the primary model is unavailable", async () => {
  const requestedModels = [];
  const reply = await callGroq([{ role: "user", content: "test" }], {
    apiKey: "test-secret",
    fetchImpl: async (_url, options) => {
      const model = JSON.parse(options.body).model;
      requestedModels.push(model);
      if (model === "openai/gpt-oss-120b") {
        return { ok: false, status: 404, headers: { get: () => null } };
      }
      return {
        ok: true,
        async json() {
          return { choices: [{ message: { content: "fallback reply" } }] };
        }
      };
    }
  });
  assert.equal(reply, "fallback reply");
  assert.deepEqual(requestedModels, ["openai/gpt-oss-120b", "openai/gpt-oss-20b"]);
});

test("prepares a private send command and does not generate it twice", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "aifriend-groq-"));
  const contextDirectory = path.join(root, "chats");
  const commandDirectory = path.join(root, "commands");
  try {
    await fs.mkdir(contextDirectory, { recursive: true });
    const event = privateEvent();
    await fs.writeFile(path.join(contextDirectory, "123.json"), JSON.stringify({
      chat_id: 123,
      messages: [event],
      pending: [event]
    }));
    let requests = 0;
    const fetchImpl = async () => {
      requests++;
      return {
        ok: true,
        async json() {
          return { choices: [{ message: { content: "Добрый день!" } }] };
        }
      };
    };
    const first = await prepareGroqCommands({
      contextDirectory,
      commandDirectory,
      apiKey: "test-secret",
      fetchImpl
    });
    assert.deepEqual(first.commandIds, ["tg-501"]);
    assert.equal(first.stats.prepared, 1);
    const command = JSON.parse(await fs.readFile(path.join(commandDirectory, "tg-501.json"), "utf8"));
    assert.deepEqual(command, {
      action: "send_message",
      chat_id: 123,
      text: "Добрый день!",
      reply_to_message_id: 77
    });

    const second = await prepareGroqCommands({
      contextDirectory,
      commandDirectory,
      apiKey: "test-secret",
      fetchImpl
    });
    assert.deepEqual(second.commandIds, []);
    assert.equal(requests, 1);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("records an explicit no-reply decision without sending a Telegram command", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "aifriend-groq-"));
  const contextDirectory = path.join(root, "chats");
  const commandDirectory = path.join(root, "commands");
  try {
    await fs.mkdir(contextDirectory, { recursive: true });
    const event = privateEvent({ type: "discussion_message" });
    await fs.writeFile(path.join(contextDirectory, "123.json"), JSON.stringify({
      chat_id: 123,
      messages: [event],
      pending: [event]
    }));
    const result = await prepareGroqCommands({
      contextDirectory,
      commandDirectory,
      apiKey: "test-secret",
      fetchImpl: async () => ({
        ok: true,
        async json() {
          return { choices: [{ message: { content: "NO_REPLY" } }] };
        }
      })
    });
    assert.deepEqual(result.commandIds, []);
    assert.equal(result.stats.ignored, 1);
    await fs.access(path.join(commandDirectory, "ignored", "tg-501.json"));
    await assert.rejects(fs.access(path.join(commandDirectory, "tg-501.json")), { code: "ENOENT" });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});


test("isolates linked group comments to their canonical channel-post thread", () => {
  const event = privateEvent({
    type: "discussion_message",
    channel_thread: { post_key: "-100:42" }
  });
  const context = {
    messages: [
      { role: "channel", type: "discussion_post_link", message_id: 700, text: "Post A", channel_thread: { post_key: "-100:42" } },
      { role: "user", type: "discussion_message", message_id: 701, text: "Comment A", channel_thread: { post_key: "-100:42" } },
      { role: "channel", type: "discussion_post_link", message_id: 800, text: "Post B", channel_thread: { post_key: "-100:43" } },
      { role: "user", type: "discussion_message", message_id: 801, text: "Comment B", channel_thread: { post_key: "-100:43" } },
      event
    ]
  };
  const selected = selectGroqContextEntries(context, event);
  assert.deepEqual(selected.map(item => item.message_id), [700, 701, 77]);
  assert.equal(selected.some(item => item.text === "Comment B"), false);
});

test("isolates forum discussion messages by Telegram message_thread_id", () => {
  const event = privateEvent({
    type: "discussion_message",
    message_thread_id: 900
  });
  const context = {
    messages: [
      { role: "user", type: "discussion_message", message_id: 901, message_thread_id: 900, text: "Same topic" },
      { role: "user", type: "discussion_message", message_id: 902, message_thread_id: 9010, text: "Other topic" },
      event
    ]
  };
  const selected = selectGroqContextEntries(context, event);
  assert.deepEqual(selected.map(item => item.message_id), [901, 77]);
});

test("uses only the reply ancestry for unlinked non-forum group messages", () => {
  const event = privateEvent({
    type: "discussion_message",
    reply_to_message_id: 10
  });
  const context = {
    messages: [
      { role: "user", type: "discussion_message", message_id: 8, reply_to_message_id: null, text: "Root comment" },
      { role: "user", type: "discussion_message", message_id: 10, reply_to_message_id: 8, text: "Parent reply" },
      { role: "user", type: "discussion_message", message_id: 11, reply_to_message_id: null, text: "Unrelated group chat" },
      event
    ]
  };
  const selected = selectGroqContextEntries(context, event);
  assert.deepEqual(selected.map(item => item.message_id), [8, 10, 77]);
  assert.equal(selected.some(item => item.text === "Unrelated group chat"), false);
});

test("uses Groq Whisper Turbo to transcribe stored Telegram voice messages", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "aifriend-groq-stt-"));
  try {
    await fs.writeFile(path.join(directory, "voice.ogg"), Buffer.from("fake-ogg-audio"));
    let request;
    const transcript = await transcribeAudioFile({
      media: { status: "available", media_type: "audio", path: "voice.ogg", mime_type: "audio/ogg" }
    }, directory, {
      apiKey: "test-secret",
      model: "whisper-large-v3-turbo",
      fetchImpl: async (url, options) => {
        request = { url, options };
        return {
          ok: true,
          async json() {
            return { text: "Привет, Лейла!", language: "Russian", duration: 2.4 };
          }
        };
      }
    });
    assert.equal(request.url, "https://api.groq.com/openai/v1/audio/transcriptions");
    assert.equal(request.options.headers.authorization, "Bearer test-secret");
    assert.equal(request.options.body.get("model"), "whisper-large-v3-turbo");
    assert.equal(request.options.body.get("response_format"), "verbose_json");
    assert.equal(transcript.text, "Привет, Лейла!");
    assert.equal(transcript.language, "ru");
    assert.equal(transcript.model, "whisper-large-v3-turbo");
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("routes on-demand searches and calculations through Groq Compound", () => {
  assert.equal(isCompoundRequest("/search current Groq models"), true);
  assert.equal(isDeepCompoundRequest("/research compare several providers"), true);
  assert.equal(selectGroqModel({ requestText: "/search current Groq models" }), "groq/compound-mini");
  assert.equal(selectGroqModel({ requestText: "/research compare several providers" }), "groq/compound");
  assert.equal(selectGroqModel({ requestText: "hello" }), "openai/gpt-oss-120b");
});

test("detects explicit English translation requests for audio captions", () => {
  assert.equal(isAudioTranslationRequested("/translate"), true);
  assert.equal(isAudioTranslationRequested("Переведи на английский"), true);
  assert.equal(isAudioTranslationRequested("Переведи это аудио"), true);
  assert.equal(isAudioTranslationRequested("Привет, как дела?"), false);
});

test("uses Groq audio translations endpoint only when explicitly requested", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "aifriend-groq-translate-"));
  try {
    await fs.writeFile(path.join(directory, "voice.ogg"), Buffer.from("fake-ogg-audio"));
    let request;
    const result = await transcribeAudioFile({
      media: { status: "available", media_type: "audio", path: "voice.ogg", mime_type: "audio/ogg" }
    }, directory, {
      apiKey: "test-secret",
      translateToEnglish: true,
      fetchImpl: async (url, options) => {
        request = { url, options };
        return { ok: true, async json() { return { text: "Hello from the voice message." }; } };
      }
    });
    assert.equal(request.url, "https://api.groq.com/openai/v1/audio/translations");
    assert.equal(request.options.body.get("model"), "whisper-large-v3");
    assert.equal(request.options.body.get("language"), "en");
    assert.equal(request.options.body.get("response_format"), "json");
    assert.equal(result.text, "Hello from the voice message.");
    assert.equal(result.language, "en");
    assert.equal(result.translated, true);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("Groq TTS is not called for Russian because Orpheus does not support it", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "aifriend-groq-tts-"));
  try {
    let calls = 0;
    const result = await generateSpeechFile("Привет!", directory, "ru", {
      apiKey: "test-secret",
      fetchImpl: async () => { calls++; throw new Error("TTS should not run"); }
    });
    assert.equal(result, null);
    assert.equal(calls, 0);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("uses Groq Orpheus TTS for short English voice replies and creates Telegram-compatible MP3", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "aifriend-groq-tts-"));
  try {
    let request;
    const result = await generateSpeechFile("You again? Fine, hello.", directory, "en", {
      apiKey: "test-secret",
      commandId: "tg-502",
      fetchImpl: async (url, options) => {
        request = { url, options };
        const bytes = Buffer.from("fake-wav");
        return {
          ok: true,
          async arrayBuffer() {
            return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
          }
        };
      },
      runFfmpeg: async args => {
        await fs.writeFile(args.at(-1), Buffer.from("fake-mp3"));
      }
    });
    assert.equal(request.url, "https://api.groq.com/openai/v1/audio/speech");
    assert.equal(request.options.headers.authorization, "Bearer test-secret");
    const payload = JSON.parse(request.options.body);
    assert.equal(payload.model, "canopylabs/orpheus-v1-english");
    assert.equal(payload.voice, "autumn");
    assert.equal(payload.input, "[sarcastic] You again? Fine, hello.");
    assert.equal(payload.response_format, "wav");
    assert.equal(result.filename, "layla-tg-502.mp3");
    await fs.access(path.join(directory, result.filename));
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("uses Layla's persona and injects only relevant long-term facts", () => {
  const event = privateEvent({ text: "Расскажи о робототехнике" });
  const messages = buildGroqMessages({ messages: [event] }, event, [], {
    summary: "Собеседник предпочитает русский язык.",
    facts: [
      { key: "language", value: "Русский" },
      { key: "games", value: "Любит Skyrim" },
      { key: "robotics", value: "Разрабатывает робототехнику" }
    ]
  });
  assert.match(SYSTEM_PROMPT, /Layla/);
  assert.match(SYSTEM_PROMPT, /цундере/iu);
  assert.match(SYSTEM_PROMPT, /базовый режим — живая дерзость/iu);
  assert.match(SYSTEM_PROMPT, /шуточные оскорбления сами по себе не означают враждебность/iu);
  assert.match(SYSTEM_PROMPT, /не отвечай на безобидную шутку шаблонным отказом/iu);
  assert.match(SYSTEM_PROMPT, /женские грамматические формы/iu);
  assert.match(SYSTEM_PROMPT, /не заканчивай каждый ответ вопросом/iu);
  assert.match(SYSTEM_PROMPT, /короткие сообщения обычно заслуживают короткого ответа/iu);
  assert.match(messages[0].content, /Собеседник предпочитает русский язык/);
  assert.match(messages[0].content, /ДОЛГОВРЕМЕННАЯ ПАМЯТЬ/);
  assert.match(messages[0].content, /robotics: Разрабатывает робототехнику/);
  assert.doesNotMatch(messages[0].content, /games: Любит Skyrim/);

  const groupEvent = privateEvent({
    type: "discussion_message",
    chat_id: -100200,
    sender: { user_id: 42, display_name: "Пользователь" }
  });
  const groupMessages = buildGroqMessages({ messages: [groupEvent] }, groupEvent, [], {
    summary: "Личная память этого участника не должна попадать в группу.",
    facts: [{ key: "private-project", value: "Личный проект пользователя" }]
  });
  assert.doesNotMatch(groupMessages[0].content, /Личная память этого участника|private-project/u);
  assert.match(SYSTEM_PROMPT, /СТРОГИЕ СЕКРЕТЫ/u);
});
