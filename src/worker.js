import { api, message } from "./telegram.js";
import { processUpdate } from "./bot.js";

const response = (text, status = 200, headers = {}) =>
  new Response(text, {
    status,
    headers: {
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      ...headers,
    },
  });
const page =
  '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>SIM FTCL-3</title><main><h1>Установка webhook</h1><form method="post" action="/setup"><label>Секрет WEBHOOK_SECRET <input required type="password" name="secret" autocomplete="off" maxlength="256"></label> <button>Установить webhook</button></form></main></html>';
async function equal(a, b) {
  if (typeof a !== "string" || a.length > 256 || !b) return false;
  const hash = (s) =>
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  const [x, y] = await Promise.all([hash(a), hash(b)]);
  const left = new Uint8Array(x),
    right = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < 32; i++) diff |= left[i] ^ right[i];
  return diff === 0;
}
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === "/setup" && req.method === "GET")
      return response(page, 200, {
        "content-type": "text/html;charset=UTF-8",
        "content-security-policy":
          "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      });
    if (!["/setup", "/telegram"].includes(url.pathname))
      return response("SIM FTCL-3", 404);
    if (req.method !== "POST") return response("Требуется POST", 405);
    if (
      !env.BOT_TOKEN ||
      !env.GEMINI_API_KEY ||
      !env.LOG_CHAT_ID ||
      !env.ADMIN_IDS ||
      !/^[-\w]{32,256}$/.test(env.WEBHOOK_SECRET || "")
    )
      return response("Проверьте переменные Worker", 503);
    try {
      if (url.pathname === "/setup") {
        if (
          url.protocol !== "https:" ||
          req.headers.get("origin") !== url.origin ||
          !req.headers
            .get("content-type")
            ?.startsWith("application/x-www-form-urlencoded")
        )
          return response("Доступ закрыт", 403);
        if (
          !(await equal(
            (await req.formData()).get("secret"),
            env.WEBHOOK_SECRET,
          ))
        )
          return response("Доступ закрыт", 403);
        await api(env, "setWebhook", {
          url: url.origin + "/telegram",
          secret_token: env.WEBHOOK_SECRET,
          allowed_updates: ["message"],
        });
        return response("Webhook установлен.");
      }
      if (
        !(await equal(
          req.headers.get("x-telegram-bot-api-secret-token"),
          env.WEBHOOK_SECRET,
        ))
      )
        return response("Доступ закрыт", 403);
      const u = await req.json(),
        m = u.message;
      if (
        !Number.isSafeInteger(u.update_id) ||
        m?.chat?.type !== "private" ||
        !Number.isSafeInteger(m.from?.id) ||
        m.from.id !== m.chat.id ||
        m.from.is_bot ||
        !(m.text || m.document)
      )
        return response("OK");
      const stub = env.INBOX.get(env.INBOX.idFromName(String(m.from.id)));
      return await stub.fetch("https://inbox/enqueue", {
        method: "POST",
        body: JSON.stringify(u),
      });
    } catch {
      return response("Сервис временно недоступен", 503);
    }
  },
};

// The durable queue commits before Telegram receives OK. Claim before external side effects.
export class Inbox {
  constructor(ctx, env) {
    this.s = ctx.storage;
    this.env = env;
  }
  async fetch(req) {
    const u = await req.json(),
      now = Date.now();
    return this.s.transaction(async (tx) => {
      const key = "seen:" + u.update_id;
      if (await tx.get(key)) return response("OK");
      const queue = (await tx.get("queue")) || [];
      if (queue.length >= 8) return response("Очередь заполнена", 429);
      // Store updates separately so a burst never exceeds the per-value limit.
      await tx.put("job:" + u.update_id, u.message);
      await tx.put(key, now);
      queue.push(u.update_id);
      await tx.put("queue", queue);
      const alarm = await tx.getAlarm();
      if (!(await tx.get("running")) && (alarm === null || alarm > now + 1000))
        await tx.setAlarm(now + 1);
      return response("OK");
    });
  }
  async alarm() {
    const s = this.s;
    const work = await s.transaction(async (tx) => {
      const queue = (await tx.get("queue")) || [],
        interrupted = await tx.get("running");
      if (interrupted) {
        await tx.delete("running");
        await tx.setAlarm(Date.now() + 1);
        return { interrupted };
      }
      const id = queue.shift();
      if (id === undefined) return null;
      const m = await tx.get("job:" + id);
      await tx.put("queue", queue);
      await tx.delete("job:" + id);
      await tx.put("running", { id, user: m.from.id });
      await tx.setAlarm(Date.now() + 240000);
      return { m, id };
    });
    if (work?.interrupted) {
      const { id, user } = work.interrupted;
      await Promise.allSettled(
        [user, this.env.LOG_CHAT_ID].map((chat) =>
          message(
            this.env,
            chat,
            "FTCL-" + id + " · Выполнение прервано. Повторный запуск отключён.",
          ),
        ),
      );
    } else if (work) {
      try {
        await processUpdate(this.env, s, work.m, work.id);
      } finally {
        await s.transaction(async (tx) => {
          await tx.delete("running");
          await tx.setAlarm(Date.now() + 1);
        });
      }
    } else {
      await s.transaction(async (tx) => {
        const now = Date.now(),
          ttl = 48 * 3600000;
        let next = Infinity;
        for (const [key, time] of await tx.list({ prefix: "seen:" })) {
          if (time + ttl <= now) await tx.delete(key);
          else next = Math.min(next, time + ttl);
        }
        if ((await tx.get("queue"))?.length) next = now + 1;
        if (Number.isFinite(next)) await tx.setAlarm(next);
      });
    }
  }
}
