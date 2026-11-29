import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { openPollingState, dispatchUpdate } from "./polling.js";
import { api } from "./telegram.js";
import { invalidVariable } from "./updates.js";

const env = process.env;
const invalid = invalidVariable(env, { webhook: false });
if (invalid) {
  console.error(invalid);
  process.exit(1);
}

const state = openPollingState(env.SQLITE_PATH || "ftcl.sqlite");
let ready = false;
createServer((req, res) => {
  if (req.method !== "GET" || !["/", "/healthz"].includes(req.url)) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(ready ? 200 : 503, { "Content-Type": "text/plain; charset=utf-8" });
  res.end(ready ? "SIM FTCL-3" : "Connecting to Telegram");
}).listen(Number(env.PORT || 3000), "0.0.0.0");

const cursorKey = "telegram:cursor:" + env.BOT_TOKEN.split(":")[0];
let cursor = state.get(cursorKey);
if (cursor && Date.now() - cursor.time > 48 * 60 * 60 * 1000) cursor = undefined;

let webhookRemoved = false;
while (true) {
  try {
    if (!webhookRemoved) {
      await api(env, "deleteWebhook", { drop_pending_updates: false });
      webhookRemoved = true;
    }
    const updates = await api(env, "getUpdates", {
      offset: cursor?.next,
      timeout: 25,
      allowed_updates: ["message"],
    }, 35000);
    ready = true;
    for (const update of updates) {
      if (!Number.isSafeInteger(update?.update_id)) continue;
      // Claim before processing so a restart cannot replay a started simulation.
      const next = { next: update.update_id + 1, time: Date.now() };
      state.put(cursorKey, next);
      cursor = next;
      try {
        await dispatchUpdate(env, state, update);
      } catch {
        console.error("Не удалось обработать обновление Telegram:", update.update_id);
      }
    }
  } catch {
    ready = false;
    console.error("Ошибка подключения к Telegram. Повтор через 5 секунд.");
    await delay(5000);
  }
}
