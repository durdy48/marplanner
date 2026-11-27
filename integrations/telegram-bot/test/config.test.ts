import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ConfigError,
  loadConfig,
  parseAllowedUsers,
  parseMorningTime,
  parsePrinterUrl,
} from "../src/config.ts";

const BASE = {
  TELEGRAM_BOT_TOKEN: "123:abc",
  TELEGRAM_ALLOWED_USERS: "111, 222",
  MP_BOOTSTRAP_KEY: "mpk-test",
  LLM_API_KEY: "gsk-test",
};

describe("config", () => {
  it("defaults to Groq for both the chat model and transcription", () => {
    const config = loadConfig(BASE);
    assert.deepEqual([...config.allowedUsers], [111, 222]);
    assert.equal(config.llm.baseUrl, "https://api.groq.com/openai/v1");
    assert.equal(config.stt.baseUrl, config.llm.baseUrl);
    assert.equal(config.stt.apiKey, "gsk-test");
    assert.match(config.stt.model, /whisper/);
    assert.equal(config.marplannerUrl, "http://marplanner:3000");
  });

  it("lets every endpoint be overridden", () => {
    const config = loadConfig({
      ...BASE,
      LLM_BASE_URL: "https://llm.example/v1/",
      LLM_MODEL: "other",
      STT_BASE_URL: "https://stt.example/v1",
      STT_API_KEY: "stt-key",
      MARPLANNER_URL: "http://marplanner:3000/family/",
    });
    assert.equal(config.llm.baseUrl, "https://llm.example/v1");
    assert.equal(config.llm.model, "other");
    assert.equal(config.stt.baseUrl, "https://stt.example/v1");
    assert.equal(config.stt.apiKey, "stt-key");
    assert.equal(config.marplannerUrl, "http://marplanner:3000/family");
  });

  it("refuses a missing secret or a malformed user list", () => {
    assert.throws(() => loadConfig({ ...BASE, TELEGRAM_BOT_TOKEN: "" }), ConfigError);
    assert.throws(() => parseAllowedUsers("111,@papa"), ConfigError);
    assert.throws(() => parseAllowedUsers(" , "), ConfigError);
  });

  it("reads the morning summary time, off when unset", () => {
    assert.equal(loadConfig(BASE).morningTime, null);
    assert.equal(loadConfig({ ...BASE, MORNING_SUMMARY_TIME: " 09:30 " }).morningTime, "09:30");
    assert.throws(() => parseMorningTime("9:30"), ConfigError);
    assert.throws(() => parseMorningTime("24:00"), ConfigError);
  });

  it("reads the printer address, off when unset", () => {
    assert.equal(loadConfig(BASE).printerUrl, null);
    assert.equal(
      loadConfig({ ...BASE, PRINTER_URL: "ipp://192.168.1.196:631/ipp/print" }).printerUrl,
      "ipp://192.168.1.196:631/ipp/print"
    );
    assert.throws(() => parsePrinterUrl("http://192.168.1.196/"), ConfigError);
    assert.throws(() => parsePrinterUrl("ipp://printer"), ConfigError);
  });
});
