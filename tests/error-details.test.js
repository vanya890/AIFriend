import test from "node:test";
import assert from "node:assert/strict";
import { safeErrorDetail } from "../src/error-details.js";

test("keeps actionable Telegram API error descriptions", () => {
  assert.equal(
    safeErrorDetail(new Error("Telegram API sendMessage failed: Bad Request: reply message not found"), "secret"),
    "Telegram API sendMessage failed: Bad Request: reply message not found"
  );
});

test("redacts a configured Telegram bot token", () => {
  const token = "123456:abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLM";
  const detail = safeErrorDetail(new Error("Request failed for https://api.telegram.org/bot" + token + "/sendMessage"), token);
  assert.equal(detail.includes(token), false);
  assert.ok(detail.includes("[REDACTED]"));
});

test("redacts token-shaped strings even without the configured secret", () => {
  const token = "123456:abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLM";
  const detail = safeErrorDetail(new Error("failed at https://api.telegram.org/bot" + token + "/sendMessage"), "");
  assert.equal(detail.includes("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLM"), false);
  assert.ok(detail.includes("[REDACTED_TELEGRAM_TOKEN]"));
});

test("bounds error details to 500 characters", () => {
  assert.equal(safeErrorDetail(new Error("x".repeat(900)), "").length, 500);
});
