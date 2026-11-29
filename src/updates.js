import { allowed } from "./bot.js";
import { api, file, message } from "./telegram.js";

export const logKey = "logChatId";
export const controlCommand = (text) =>
  /^\/(setlog|removelog|chatid|status)(?:@([\w]+))?$/i.exec(text?.trim() ?? "");

export function invalidVariable(env, { webhook = true } = {}) {
  const variables = [
    ["BOT_TOKEN", /^\d+:[\w-]+$/],
    ["GEMINI_API_KEY", /^[^\s]+$/],
    ["ADMIN_IDS", /^\s*[1-9]\d*(?:\s*,\s*[1-9]\d*)*\s*$/],
    ...(webhook ? [["WEBHOOK_SECRET", /^[-\w]{32,256}$/]] : []),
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

export async function manageLog(env, storage, m, command) {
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

export function routeUpdate(env, update) {
  const m = update?.message;
  if (
    !Number.isSafeInteger(update?.update_id) ||
    !Number.isSafeInteger(m?.from?.id) ||
    !Number.isSafeInteger(m.chat?.id) ||
    m.from.is_bot ||
    m.sender_chat
  )
    return;

  const command = controlCommand(m.text);
  const privateChat = m.chat.type === "private" && m.from.id === m.chat.id;
  if (command) {
    const group = ["group", "supergroup"].includes(m.chat.type);
    if (!(group || privateChat) || !allowed(env, m.from.id)) return;
  } else if (!privateChat || !(m.text || m.document)) {
    return;
  }
  return { m, command };
}
