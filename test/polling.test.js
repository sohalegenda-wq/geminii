import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createUpdateDispatcher, dispatchUpdate, openPollingState } from "../src/polling.js";

test("polling uses the same commands and keeps group settings in SQLite", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ftcl-"));
  const path = join(dir, "test.sqlite");
  let state = openPollingState(path);
  t.after(() => {
    state.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const sent = [], prompts = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url.startsWith("https://generativelanguage.googleapis.com/")) {
      prompts.push(JSON.parse(options.body).contents[0].parts[0].text);
      return Response.json({ candidates: [{ content: { parts: [
        { text: "Internal", thought: true },
        { text: "Ответ Gemini" },
      ] } }] });
    }
    assert.match(url, /^https:\/\/api\.telegram\.org\//);
    sent.push(options.body instanceof FormData
      ? Object.fromEntries(options.body)
      : JSON.parse(options.body));
    return Response.json({ ok: true, result: true });
  });
  const env = { BOT_TOKEN: "10:test", ADMIN_IDS: "4" };
  const submit = (text, from, chat, type) =>
    dispatchUpdate(env, state, {
      update_id: 1,
      message: { text, from: { id: from }, chat: { id: chat, type } },
    });

  await submit("/start", 8, 8, "private");
  assert.match(sent.at(-1).text, /копии видят участники группы/);
  assert.equal(sent.at(-1).reply_markup.remove_keyboard, true);
  await submit("/setlog", 8, -5, "supergroup");
  assert.equal(sent.length, 1);
  await submit("/setlog", 4, -5, "supergroup");
  assert.equal(sent.at(-2).document.name, "ftcl-check.txt");
  assert.equal(sent.at(-1).text, "Группа контроля успешно подключена");

  state.close();
  state = openPollingState(path);
  await submit("/status", 4, 4, "private");
  assert.match(sent.at(-1).text, /подключена: -5$/);
  const question = "Что такое офсайд?";
  await submit(question, 8, 8, "private");
  assert.deepEqual(prompts, [question]);
  assert.equal(sent.at(-2).chat_id, -5);
  assert.equal(sent.at(-2).text, question);
  assert.equal(sent.at(-1).chat_id, 8);
  assert.equal(sent.at(-1).text, "Ответ Gemini");
  await submit("Первое сообщение", 7, 7, "private");
  assert.equal(sent.at(-1).chat_id, 7);
  assert.match(sent.at(-1).text, /копии видят участники группы/);
  await submit("/removelog", 4, 4, "private");
  await submit(question, 8, 8, "private");
  assert.match(sent.at(-1).text, /подключить группу/);
  assert.deepEqual(prompts, [question]);
});

test("polling batches template parts and keeps Gemini history isolated", { timeout: 2000 }, async (t) => {
  const state = openPollingState(":memory:");
  t.after(() => state.close());
  state.put("logChatId", -5);
  state.put("chat-notice:8", true);
  state.put("chat-notice:9", true);
  const requests = [];
  const group = [];
  const replies = [];
  let notify;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const body = JSON.parse(options.body);
    if (url.startsWith("https://generativelanguage.googleapis.com/")) {
      assert.match(url, /\/gemini-3\.5-flash-lite:generateContent$/);
      requests.push(body.contents.map((entry) => [
        entry.role, entry.parts[0].text,
      ]));
      return Response.json({ candidates: [{ content: { parts: [{ text: "Готово" }] } }] });
    }

    if (body.chat_id === -5) group.push(body.text);
    else {
      replies.push(body.chat_id);
      notify?.();
    }
    return Response.json({ ok: true, result: true });
  });
  const env = { BOT_TOKEN: "10:test", ADMIN_IDS: "4", GEMINI_MODEL: "old" };
  const dispatch = createUpdateDispatcher(env, state, 5);
  let id = 0;
  const update = (user, text) => ({
    update_id: ++id,
    message: { text, from: { id: user }, chat: { id: user, type: "private" } },
  });

  const firstReply = new Promise((resolve) => { notify = resolve; });
  dispatch(update(8, "Состав"));
  dispatch(update(8, "Тактика"));
  await firstReply;
  await dispatchUpdate(env, state, update(8, "А кто капитан?"));
  await dispatchUpdate(env, state, update(9, "Мой вопрос"));

  assert.deepEqual(group, ["Состав", "Тактика", "А кто капитан?", "Мой вопрос"]);
  assert.deepEqual(replies, [8, 8, 9]);
  assert.deepEqual(requests, [
    [["user", "Состав\n\nТактика"]],
    [["user", "Состав\n\nТактика"], ["model", "Готово"], ["user", "А кто капитан?"]],
    [["user", "Мой вопрос"]],
  ]);
});
