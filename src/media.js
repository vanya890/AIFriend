import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_VIDEO_BYTES = 20 * 1024 * 1024;
const MAX_AUDIO_BYTES = 20 * 1024 * 1024;
const MAX_ATTEMPTS = 3;
const MAX_VIDEO_FRAMES = 8;

export function selectImageFile(message) {
  if (Array.isArray(message.photo) && message.photo.length) {
    const photo = [...message.photo].sort((a, b) =>
      (b.file_size || 0) - (a.file_size || 0) ||
      (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0)
    )[0];
    return { ...photo, media_kind: "photo", mime_type: "image/jpeg" };
  }
  const document = message.document;
  if (document && /^image\/(jpeg|png|webp|gif)$/i.test(document.mime_type || "")) {
    return { ...document, media_kind: "document" };
  }
  return null;
}

export function selectVideoFile(message) {
  for (const [field, kind] of [["video", "video"], ["video_note", "video_note"], ["animation", "animation"]]) {
    const item = message[field];
    if (item && item.file_id) return { ...item, media_kind: kind, mime_type: item.mime_type || "video/mp4" };
  }
  const document = message.document;
  if (document && document.file_id && /^video\/(mp4|webm|quicktime|x-matroska)$/i.test(document.mime_type || "")) {
    return { ...document, media_kind: "document", mime_type: document.mime_type };
  }
  return null;
}

export function selectAudioFile(message) {
  for (const [field, kind, fallbackMime] of [
    ["voice", "voice", "audio/ogg"],
    ["audio", "audio", "audio/mpeg"]
  ]) {
    const item = message[field];
    if (item && item.file_id) {
      return { ...item, media_kind: kind, mime_type: item.mime_type || fallbackMime };
    }
  }
  const document = message.document;
  if (document?.file_id && /^audio\/(ogg|mpeg|mp4|wav|x-wav|flac|webm|aac|x-m4a)$/i.test(document.mime_type || "")) {
    return { ...document, media_kind: "audio_document" };
  }
  return null;
}

export function selectTelegramMedia(message) {
  return selectImageFile(message) || selectVideoFile(message) || selectAudioFile(message);
}

export function detectImageFormat(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return { mime_type: "image/jpeg", extension: "jpg" };
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return { mime_type: "image/png", extension: "png" };
  if (buffer.length >= 6 && ["GIF87a", "GIF89a"].includes(buffer.toString("ascii", 0, 6))) return { mime_type: "image/gif", extension: "gif" };
  if (buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") return { mime_type: "image/webp", extension: "webp" };
  return null;
}

function videoExtension(mime) {
  return ({ "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov", "video/x-matroska": "mkv" })[String(mime || "").toLowerCase()] || "mp4";
}

function audioExtension(mime) {
  return ({
    "audio/ogg": "ogg",
    "audio/mpeg": "mp3",
    "audio/mp3": "mp3",
    "audio/mp4": "m4a",
    "audio/x-m4a": "m4a",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
    "audio/flac": "flac",
    "audio/webm": "webm",
    "audio/aac": "aac"
  })[String(mime || "").toLowerCase()] || null;
}

function validVideo(buffer, mime) {
  if (buffer.length < 12) return false;
  if (mime === "video/webm" || mime === "video/x-matroska") return buffer.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  return buffer.toString("ascii", 4, 8) === "ftyp";
}

async function wait(ms) { await new Promise(resolve => setTimeout(resolve, ms)); }

async function fetchTelegramFile(fileId, token) {
  const response = await fetch("https://api.telegram.org/bot" + token + "/getFile", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ file_id: fileId }),
    signal: AbortSignal.timeout(25000)
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error("Telegram getFile failed: " + (result.description || response.status));
  return result.result;
}

async function downloadTelegramFile(selected, token, limit) {
  const file = await fetchTelegramFile(selected.file_id, token);
  if (file.file_size && file.file_size > limit) return { skipped: true, file_size: file.file_size };
  const response = await fetch("https://api.telegram.org/file/bot" + token + "/" + file.file_path, { signal: AbortSignal.timeout(45000) });
  if (!response.ok) throw new Error("Telegram file download failed: HTTP " + response.status);
  const length = Number(response.headers.get("content-length") || 0);
  if (length > limit) return { skipped: true, file_size: length };
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!bytes.length || bytes.length > limit) return { skipped: true, file_size: bytes.length };
  return { bytes };
}

async function extractVideoFrames(videoPath, prefix) {
  const pattern = prefix + "_frame_%02d.jpg";
  await new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-y", "-i", videoPath,
      "-vf", "fps=1,scale='min(1280,iw)':-2",
      "-frames:v", String(MAX_VIDEO_FRAMES), "-q:v", "3", pattern
    ], { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", chunk => { stderr += chunk.toString(); });
    child.on("error", reject);
    child.on("close", code => code === 0 ? resolve() : reject(new Error("ffmpeg frame extraction failed: " + stderr.slice(-1000))));
  });
  const dir = path.dirname(videoPath);
  const base = path.basename(prefix);
  return (await fs.readdir(dir)).filter(name => name.startsWith(base + "_frame_") && name.endsWith(".jpg")).sort().map(name => path.join(dir, name));
}

function makeFilename(chat, message, selected, extension) {
  const chatPart = String(chat.id).replace(/[^0-9-]/g, "").replace(/-/g, "m");
  const unique = String(selected.file_unique_id || selected.file_id).replace(/[^A-Za-z0-9_-]/g, "");
  return chatPart + "_" + message.message_id + "_" + unique + "." + extension;
}

function artifactMetadata(filename, downloaded, selected) {
  return {
    status: "available",
    path: filename,
    artifact_name: "telegram-media-" + (process.env.GITHUB_RUN_ID || "local"),
    artifact_run_id: process.env.GITHUB_RUN_ID || null,
    mime_type: selected.mime_type,
    size: downloaded.bytes.length,
    file_unique_id: selected.file_unique_id
  };
}

async function saveImage(selected, message, chat, token, directory) {
  if (selected.file_size && selected.file_size > MAX_IMAGE_BYTES) return { status: "skipped", reason: "Image exceeds the 8 MiB storage limit.", file_size: selected.file_size };
  const downloaded = await downloadTelegramFile(selected, token, MAX_IMAGE_BYTES);
  if (downloaded.skipped) return { status: "skipped", reason: "Image exceeds the 8 MiB storage limit.", file_size: downloaded.file_size };
  const format = detectImageFormat(downloaded.bytes);
  if (!format) return { status: "skipped", reason: "Downloaded file is not a supported JPEG, PNG, GIF, or WebP image." };
  await fs.mkdir(directory, { recursive: true });
  const filename = makeFilename(chat, message, selected, format.extension);
  await fs.writeFile(path.join(directory, filename), downloaded.bytes);
  return { ...artifactMetadata(filename, downloaded, selected), mime_type: format.mime_type, media_type: "photo" };
}

async function saveVideo(selected, message, chat, token, directory) {
  if (selected.file_size && selected.file_size > MAX_VIDEO_BYTES) return { status: "skipped", reason: "Video exceeds the 20 MiB Telegram Bot API download limit.", file_size: selected.file_size };
  const downloaded = await downloadTelegramFile(selected, token, MAX_VIDEO_BYTES);
  if (downloaded.skipped) return { status: "skipped", reason: "Video exceeds the 20 MiB Telegram Bot API download limit.", file_size: downloaded.file_size };
  if (!validVideo(downloaded.bytes, selected.mime_type)) return { status: "skipped", reason: "Downloaded file does not match a supported video container." };
  await fs.mkdir(directory, { recursive: true });
  const filename = makeFilename(chat, message, selected, videoExtension(selected.mime_type));
  const target = path.join(directory, filename);
  await fs.writeFile(target, downloaded.bytes);
  const prefix = target.slice(0, -path.extname(target).length);
  const frames = await extractVideoFrames(target, prefix);
  if (!frames.length) throw new Error("Video downloaded, but FFmpeg produced no inspectable frames.");
  return {
    ...artifactMetadata(filename, downloaded, selected),
    media_type: "video",
    frames: frames.map(frame => path.basename(frame)),
    frame_count: frames.length,
    duration: selected.duration || null,
    width: selected.width || null,
    height: selected.height || null
  };
}

async function saveAudio(selected, message, chat, token, directory) {
  if (selected.file_size && selected.file_size > MAX_AUDIO_BYTES) return { status: "skipped", reason: "Audio exceeds the 20 MiB Telegram Bot API download limit.", file_size: selected.file_size };
  const extension = audioExtension(selected.mime_type);
  if (!extension) return { status: "skipped", reason: "Unsupported Telegram audio format." };
  const downloaded = await downloadTelegramFile(selected, token, MAX_AUDIO_BYTES);
  if (downloaded.skipped) return { status: "skipped", reason: "Audio exceeds the 20 MiB Telegram Bot API download limit.", file_size: downloaded.file_size };
  await fs.mkdir(directory, { recursive: true });
  const filename = makeFilename(chat, message, selected, extension);
  await fs.writeFile(path.join(directory, filename), downloaded.bytes);
  return {
    ...artifactMetadata(filename, downloaded, selected),
    media_type: "audio",
    duration: selected.duration || null,
    title: selected.title || null,
    performer: selected.performer || null
  };
}

export async function saveTelegramMedia(message, chat, options = {}) {
  const selected = selectTelegramMedia(message);
  if (!selected) return null;
  const token = options.token || process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("Missing TELEGRAM_BOT_TOKEN");
  const directory = options.directory || process.env.AIFRIEND_MEDIA_DIR || "/tmp/aifriend-media";
  let lastError;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    try {
      if (selected.mime_type.startsWith("image/")) return await saveImage(selected, message, chat, token, directory);
      if (selected.mime_type.startsWith("video/")) return await saveVideo(selected, message, chat, token, directory);
      return await saveAudio(selected, message, chat, token, directory);
    } catch (error) {
      lastError = error;
      if (attempt + 1 < MAX_ATTEMPTS) await wait(500 * (2 ** attempt));
    }
  }
  throw new Error("Unable to retrieve Telegram media after " + MAX_ATTEMPTS + " attempts: " + (lastError?.message || "unknown error"));
}

export const saveTelegramImage = saveTelegramMedia;
