import { DatabaseSync } from "node:sqlite";
import { chatWithGemini } from "./gemini-chat.js";
import { logKey, manageLog, routeUpdate } from "./updates.js";

export function openPollingState(path) {
  const db = new DatabaseSync(path);
  db.exec("CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const get = db.prepare("SELECT value FROM state WHERE key = ?");
  const put = db.prepare("INSERT OR REPLACE INTO state (key, value) VALUES (?, ?)");
  const remove = db.prepare("DELETE FROM state WHERE key = ?");
  return {
    get(key) {
      const row = get.get(key);
      return row ? JSON.parse(row.value) : undefined;
    },
    put(key, value) {
      put.run(key, JSON.stringify(value));
    },
    delete(key) {
      return remove.run(key).changes > 0;
    },
    close() {
      db.close();
    },
  };
}

export async function dispatchUpdate(env, state, update) {
  const route = routeUpdate(env, update);
  if (!route) return;
  const { m, command } = route;
  if (command) return manageLog(env, state, m, command);
  return chatWithGemini(env, state, update, state.get(logKey));
}

export function createUpdateDispatcher(env, state) {
  const chains = new Map();

  return (update) => {
    const route = routeUpdate(env, update);
    if (!route) return;
    const { m, command } = route;
    const key = command ? "settings" : String(m.from.id);
    const previous = chains.get(key) ?? Promise.resolve();
    const job = previous
      .then(() => dispatchUpdate(env, state, update))
      .catch(() => {
        console.error("Не удалось обработать обновление Telegram:", update.update_id);
      });
    chains.set(key, job);
    void job.then(() => {
      if (chains.get(key) === job) chains.delete(key);
    });
  };
}
