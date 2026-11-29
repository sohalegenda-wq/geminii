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

export async function dispatchUpdate(env, state, update, parts) {
  const route = routeUpdate(env, update);
  if (!route) return;
  const { m, command } = route;
  if (command) return manageLog(env, state, m, command);

  return chatWithGemini(env, state, update, state.get(logKey), parts);
}

export function createUpdateDispatcher(env, state, pauseMs = 3000) {
  const batches = new Map();
  const chains = new Map();

  function enqueue(key, update, parts) {
    const job = Promise.resolve(chains.get(key))
      .then(() => dispatchUpdate(env, state, update, parts))
      .catch(() => {
        console.error("Не удалось обработать обновление Telegram:", update.update_id);
      });
    chains.set(key, job);
    void job.then(() => {
      if (chains.get(key) === job) chains.delete(key);
    });
  }

  function flush(key) {
    const batch = batches.get(key);
    if (!batch) return;
    clearTimeout(batch.timer);
    batches.delete(key);
    enqueue(key, batch.update, batch.parts);
  }

  return (update) => {
    const route = routeUpdate(env, update);
    if (!route) return;
    const { m, command } = route;
    if (command) {
      enqueue("settings", update);
      return;
    }

    const key = m.from.id;
    if (m.document || !m.text?.trim() || m.text.trimStart().startsWith("/")) {
      flush(key);
      enqueue(key, update);
      return;
    }

    let batch = batches.get(key);
    if (batch && batch.parts.length >= 8) {
      flush(key);
      batch = undefined;
    }
    if (!batch) {
      batch = { update, parts: [] };
      batches.set(key, batch);
    }
    clearTimeout(batch.timer);
    batch.parts.push(m.text);
    batch.timer = setTimeout(() => flush(key), pauseMs);
  };
}
