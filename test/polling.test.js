import test from "node:test";
import assert from "node:assert/strict";
import { dispatchUpdate } from "../src/polling.js";

class State extends Map {
  put(key, value) { this.set(key, structuredClone(value)); }
  get(key) { return structuredClone(super.get(key)); }
  delete(key) { return super.delete(key); }
}

test("polling sends every user request to the admin group and Gemini", async (t) => {
  const state = new State([["logChatId", -1005]]);
  const telegram = [];
  const prompts = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url.startsWith("https://generativelanguage.googleapis.com/")) {
      prompts.push(JSON.parse(options.body).contents.at(-1).parts[0].text);
      return Response.json({
        candidates: [{ content: { parts: [{ text: "Ответ" }] } }],
      });
    }
    telegram.push(JSON.parse(options.body));
    return Response.json({ ok: true, result: true });
  });

  const env = { BOT_TOKEN: "10:test", GEMINI_API_KEY: "example", ADMIN_IDS: "4" };
  await dispatchUpdate(env, state, {
    update_id: 1,
    message: {
      text: "Первый вопрос",
      from: { id: 8, username: "user" },
      chat: { id: 8, type: "private" },
    },
  });
  await dispatchUpdate(env, state, {
    update_id: 2,
    message: {
      text: "Второй вопрос",
      from: { id: 8, username: "user" },
      chat: { id: 8, type: "private" },
    },
  });

  assert.deepEqual(prompts, ["Первый вопрос", "Второй вопрос"]);
  assert.deepEqual(telegram.map((item) => item.chat_id), [-1005, 8, -1005, 8]);
  assert.match(telegram[0].text, /Первый вопрос/);
  assert.match(telegram[2].text, /Второй вопрос/);
});
