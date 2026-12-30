import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.js";
import { chatWithGemini } from "../src/gemini-chat.js";
import { routeUpdate } from "../src/updates.js";

const env = {
  BOT_TOKEN: "10:test",
  GEMINI_API_KEY: "example",
  ADMIN_IDS: "4",
  WEBHOOK_SECRET: "x".repeat(32),
};

test("private user text is routed to Gemini", () => {
  const route = routeUpdate(env, {
    update_id: 1,
    message: {
      text: "Что такое офсайд?",
      from: { id: 8 },
      chat: { id: 8, type: "private" },
    },
  });
  assert.equal(route.m.from.id, 8);
  assert.equal(route.command, undefined);
});

test("each prompt is copied to admins with sender identity and answered by Gemini", async (t) => {
  const sent = [];
  let prompt;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url.startsWith("https://generativelanguage.googleapis.com/")) {
      prompt = JSON.parse(options.body).contents[0].parts[0].text;
      return Response.json({
        candidates: [{ content: { parts: [{ text: "Ответ Gemini" }] } }],
      });
    }
    sent.push(JSON.parse(options.body));
    return Response.json({ ok: true, result: true });
  });

  await chatWithGemini(env, new Map(), {
    message: {
      text: "Что такое офсайд?",
      from: { id: 8, username: "player" },
    },
  }, -1005);

  assert.equal(prompt, "Что такое офсайд?");
  assert.equal(sent.length, 2);
  assert.equal(sent[0].chat_id, -1005);
  assert.match(sent[0].text, /@player/);
  assert.match(sent[0].text, /Telegram ID: 8/);
  assert.match(sent[0].text, /Что такое офсайд\?/);
  assert.equal(sent[1].chat_id, 8);
  assert.equal(sent[1].text, "Ответ Gemini");
});

test("request is not sent to Gemini if the admin group is missing", async (t) => {
  const sent = [];
  const mock = t.mock.method(globalThis, "fetch", async (url, options) => {
    sent.push(url);
    return Response.json({ ok: true, result: true });
  });
  await chatWithGemini(env, new Map(), {
    message: { text: "Привет", from: { id: 8 } },
  }, null);
  assert.equal(mock.mock.callCount(), 1);
  assert.match(sent[0], /^https:\/\/api\.telegram\.org/);
});

test("start gives a short introduction without calling Gemini", async (t) => {
  const sent = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    sent.push(JSON.parse(options.body));
    return Response.json({ ok: true, result: true });
  });
  await chatWithGemini(env, new Map(), {
    message: { text: "/start", from: { id: 8 } },
  }, -1005);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /Я Gemini/);
});

test("webhook setup remains protected", async (t) => {
  const mock = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ ok: true, result: true }),
  );
  const request = new Request("https://unit.test/setup", {
    method: "POST",
    headers: { origin: "https://unit.test" },
    body: new URLSearchParams({ secret: env.WEBHOOK_SECRET }),
  });
  const result = await worker.fetch(request, env);
  assert.equal(result.status, 200);
  assert.equal(await result.text(), "Webhook установлен.");
  assert.equal(mock.mock.callCount(), 1);
});
