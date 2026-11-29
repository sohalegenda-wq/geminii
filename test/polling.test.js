import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dispatchUpdate, openPollingState } from "../src/polling.js";

test("polling uses the same commands and keeps group settings in SQLite", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ftcl-"));
  const path = join(dir, "test.sqlite");
  let state = openPollingState(path);
  t.after(() => {
    state.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const sent = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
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
  assert.ok(sent.at(-1).reply_markup.keyboard);
  await submit("/setlog", 8, -5, "supergroup");
  assert.equal(sent.length, 1);
  await submit("/setlog", 4, -5, "supergroup");
  assert.equal(sent.at(-2).document.name, "ftcl-check.txt");
  assert.equal(sent.at(-1).text, "Группа контроля успешно подключена");

  state.close();
  state = openPollingState(path);
  await submit("/status", 4, 4, "private");
  assert.match(sent.at(-1).text, /подключена: -5$/);
  await submit("/removelog", 4, 4, "private");
  await submit("/sim\nМатч", 8, 8, "private");
  assert.match(sent.at(-1).text, /Группа контроля не подключена/);
});
