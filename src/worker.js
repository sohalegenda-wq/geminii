import { api, file, message } from "./telegram.js";
import { allowed, processUpdate } from "./bot.js";

const response = (text, status = 200, headers = {}) =>
  new Response(text, {
    status,
    headers: {
      "cache-control": "no-store",
      "content-type": "text/plain; charset=UTF-8",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      ...headers,
    },
  });
const page =
  '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>SIM FTCL-3</title><main><h1>Установка webhook</h1><form method="post" action="/setup" enctype="application/x-www-form-urlencoded" accept-charset="UTF-8"><label>Секрет WEBHOOK_SECRET <input required type="password" name="secret" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="256"></label> <button>Установить webhook</button></form></main></html>';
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
const logKey = "logChatId";
const settings = (env) => env.INBOX.get(env.INBOX.idFromName("settings"));
const controlCommand = (text) =>
  /^\/(setlog|removelog|chatid|status)(?:@([\w]+))?$/i.exec(text?.trim() ?? "");

function invalidVariable(env) {
  const variables = [
    ["BOT_TOKEN", /^\d+:[\w-]+$/],
    ["GEMINI_API_KEY", /^[^\s]+$/],
    ["ADMIN_IDS", /^\s*[1-9]\d*(?:\s*,\s*[1-9]\d*)*\s*$/],
    ["WEBHOOK_SECRET", /^[-\w]{32,256}$/],
    ["GEMINI_MODEL", /^[a-zA-Z0-9.-]+$/],
  ];
  for (const [name, pattern] of variables) {
    const value = env[name];
    if (!value && name === "GEMINI_MODEL") continue;
    if (typeof value !== "string" || !value.trim())
      return "Не задана переменная " + name;
    if (!pattern.test(value)) return "Некорректная переменная " + name;
  }
}

async function manageLog(env, storage, m, command) {
  const [, name, username] = command;
  const chat = m.chat.id;
  if (username) {
    const bot = await api(env, "getMe", {});
    if (username.toLowerCase() !== bot.username?.toLowerCase()) return;
  }
  switch (name.toLowerCase()) {
    case "chatid":
      return message(env, chat, "ID текущего чата: " + chat);
    case "status": {
      const log = await storage.get(logKey);
      return message(env, chat, log == null
        ? "Бот работает. Группа контроля не подключена. Симуляции недоступны."
        : "Бот работает. Группа контроля подключена: " + log);
    }
    case "removelog": {
      const removed = await storage.delete(logKey);
      return message(env, chat, removed
        ? "Группа контроля отключена"
        : "Группа контроля не подключена");
    }
    case "setlog":
      if (!["group", "supergroup"].includes(m.chat.type))
        return message(env, chat, "Отправьте /setlog в группе контроля.");
      try {
        await message(env, chat, "Проверка отправки сообщений SIM FTCL-3.");
        await file(
          env,
          chat,
          "Проверка отправки документов SIM FTCL-3.",
          "ftcl-check.txt",
          "Проверка документов",
        );
      } catch {
        const error =
          "Группа не подключена. Разрешите боту отправлять сообщения и документы и повторите /setlog.";
        return message(env, chat, error).catch(() =>
          message(env, m.from.id, error).catch(() => {}),
        );
      }
      await storage.put(logKey, chat);
      return message(env, chat, "Группа контроля успешно подключена");
  }
}

async function installWebhook(req, env, url) {
  if (url.protocol !== "https:")
    return response("Откройте страницу /setup по HTTPS.", 403);

  const origin = req.headers.get("origin");
  const site = req.headers.get("sec-fetch-site");
  const referer = req.headers.get("referer");
  const refererOrigin = referer ? URL.parse(referer)?.origin : null;
  if (
    (origin !== null && origin !== "null" && origin !== url.origin) ||
    (site !== null && site !== "same-origin") ||
    (referer !== null && refererOrigin !== url.origin)
  )
    return response("Установка доступна только со страницы /setup этого сайта.", 403);

  // Some browsers omit Origin or send null on a form POST.
  if (origin !== url.origin && site !== "same-origin" && refererOrigin !== url.origin)
    return response("Не удалось подтвердить источник формы. Откройте /setup напрямую в Safari и отправьте форму снова.", 403);

  const type = req.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (type !== "application/x-www-form-urlencoded")
    return response("Неподдерживаемый формат формы. Откройте /setup и отправьте форму снова.", 415);

  let fields;
  try {
    fields = (await req.formData()).getAll("secret");
  } catch {
    return response("Не удалось прочитать форму. Обновите /setup и попробуйте снова.", 400);
  }
  if (fields.length > 1) return response("В форме должно быть одно поле WEBHOOK_SECRET.", 400);
  if (!fields[0]) return response("Введите WEBHOOK_SECRET.", 400);
  if (!(await equal(fields[0], env.WEBHOOK_SECRET)))
    return response("WEBHOOK_SECRET не совпадает с настройкой Worker.", 403);

  try {
    await api(env, "setWebhook", {
      url: url.origin + "/telegram",
      secret_token: env.WEBHOOK_SECRET,
      allowed_updates: ["message"],
    });
  } catch {
    return response("Telegram не подтвердил установку webhook. Проверьте BOT_TOKEN и повторите попытку.", 502);
  }
  return response("Webhook установлен.");
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === "/setup" && req.method === "GET")
      return response(page, 200, {
        "content-type": "text/html;charset=UTF-8",
        "referrer-policy": "same-origin",
        "content-security-policy":
          "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      });
    if (!["/setup", "/telegram"].includes(url.pathname))
      return response("SIM FTCL-3", 404);
    if (req.method !== "POST") return response("Требуется POST", 405);
    const invalid = invalidVariable(env);
    if (invalid) return response(invalid, 503);
    try {
      if (url.pathname === "/setup")
        return await installWebhook(req, env, url);
      if (
        !(await equal(
          req.headers.get("x-telegram-bot-api-secret-token"),
          env.WEBHOOK_SECRET,
        ))
      )
        return response("Не удалось подтвердить секрет webhook Telegram.", 403);
      const u = await req.json(),
        m = u.message;
      if (
        !Number.isSafeInteger(u.update_id) ||
        !Number.isSafeInteger(m?.from?.id) ||
        !Number.isSafeInteger(m.chat?.id) ||
        m.from.is_bot ||
        m.sender_chat
      )
        return response("OK");

      const command = controlCommand(m.text);
      const privateChat = m.chat.type === "private" && m.from.id === m.chat.id;
      const group = ["group", "supergroup"].includes(m.chat.type);
      if (command) {
        if (!(group || privateChat)) return response("OK");
        if (!allowed(env, m.from.id)) return response("OK");
      } else if (!privateChat || !(m.text || m.document)) {
        return response("OK");
      }

      const stub = command
        ? settings(env)
        : env.INBOX.get(env.INBOX.idFromName(String(m.from.id)));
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
    if (req.method === "GET" && new URL(req.url).pathname === "/log")
      return Response.json((await this.s.get(logKey)) ?? null);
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
      const { id, user, log } = work.interrupted;
      await Promise.allSettled(
        [user, ...(log == null ? [] : [log])].map((chat) =>
          message(
            this.env,
            chat,
            "FTCL-" + id + " · Выполнение прервано. Повторный запуск отключён.",
          ),
        ),
      );
    } else if (work) {
      try {
        const command = controlCommand(work.m.text);
        if (command) {
          if (allowed(this.env, work.m.from.id))
            await manageLog(this.env, s, work.m, command);
        } else {
          const result = await settings(this.env).fetch("https://inbox/log");
          if (!result.ok) throw Error("settings");
          const log = await result.json();
          await s.put("running", { id: work.id, user: work.m.from.id, log });
          await processUpdate(this.env, s, work.m, work.id, log);
        }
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
