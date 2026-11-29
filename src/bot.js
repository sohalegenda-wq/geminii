import { inspect, extract, narration, Quota } from "./model.js";
import { play, protocol } from "./match.js";
import { message, file, deliver, readTemplate } from "./telegram.js";

const sim = "Провести симуляцию",
  check = "Проверить шаблон",
  info = "Информация",
  admin = "Админ-панель";
const notice =
  "Оригинал каждого принятого шаблона получит группа контроля. Для проверки и извлечения параметров текст передаётся Google Gemini. Отправляйте только игровые данные. Anti-Fraud снижает риск накруток, но может ошибаться.";
const help =
  "Отправьте шаблон матча обычным сообщением или файлом TXT в UTF-8 до 128 КиБ. Для одной проверки без симуляции используйте /check.\n\n" +
  notice;
export const allowed = (env, id) =>
  String(env.ADMIN_IDS || "")
    .split(",")
    .some((x) => x.trim() === String(id));
const digest = async (bytes) =>
  Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
export async function processUpdate(env, storage, m, id, log) {
  const user = m.from.id,
    input = m.text ?? m.caption ?? "";
  const menu = {
    keyboard: [
      [sim, check],
      [info, ...(allowed(env, user) ? [admin] : [])],
    ],
    resize_keyboard: true,
  };
  if (input === admin || input === "/admin")
    return message(
      env,
      user,
      allowed(env, user)
        ? "Админ-панель SIM FTCL-3\nГруппа контроля: " +
            (log ?? "не подключена") +
            "\nМодель: " +
            (env.GEMINI_MODEL || "gemini-3.8-flash") +
            "\nОригиналы, решения проверки и протоколы публикуются в группе. Для повторной проверки нужен новый шаблон."
        : "Доступ только для администратора.",
    );
  const unavailable =
    "Группа контроля не подключена. Для запуска администратор должен отправить /setlog в группе.";
  if (input === sim || input === check) {
    if (log == null) return message(env, user, unavailable);
    return message(
      env,
      user,
      (input === sim ? "SIM" : "CHECK") +
        " · Ответьте на это сообщение шаблоном матча или файлом TXT.\n" +
        notice,
      { reply_markup: { force_reply: true } },
    );
  }
  const cmd = /^\/(sim|check)(?:@[\w]+)?(?:\r?\n|[ \t]|$)/.exec(input);
  const reply = m.reply_to_message;
  const plainTemplate = input !== info && !input.trimStart().startsWith("/") &&
    (m.document || input.trim());
  const mode =
    cmd?.[1] ||
    (reply?.from?.is_bot &&
      reply.from.id === Number(env.BOT_TOKEN.split(":")[0]) &&
      /^(SIM|CHECK) ·/.exec(reply.text)?.[1]?.toLowerCase()) ||
    (plainTemplate ? "sim" : undefined);
  if (!mode) return message(env, user, help, { reply_markup: menu });
  if (log == null) return message(env, user, unavailable);
  const now = Date.now();
  let original;
  try {
    original = await readTemplate(
      env,
      m,
      cmd ? input.slice(cmd[0].length) : input,
    );
  } catch {
    return message(
      env,
      user,
      "Шаблон не принят. Нужен непустой текст или TXT в UTF-8 до 128 КиБ.\n" +
        help,
    );
  }
  const hash = await digest(original.bytes);
  const tag = "FTCL-" + String(id).padStart(5, "0");
  let stage = "проверка безопасности";
  try {
    const limited = now - ((await storage.get("last")) || 0) < 30000;
    let audit;
    if (!limited) {
      await storage.put("last", now);
      // Keep the original in the control group even if Gemini fails.
      audit = await inspect(env, original.text).then(
        (result) => ({ result }),
        (error) => ({ error }),
      );
    }
    stage = "журналирование оригинала";
    await file(
      env,
      log,
      original.bytes,
      tag + ".txt",
      [
        "SIM FTCL-3 | " +
          (mode === "sim" ? "Новая симуляция" : "Проверка шаблона"),
        tag,
        "Симер: " +
          (m.from.username ? "@" + m.from.username : "без имени пользователя"),
        "Telegram ID: " + user,
        "SHA-256: " + hash,
        "Статус: На проверке",
      ].join("\n"),
    );
    stage = "проверка безопасности";
    if (limited) {
      await message(
        env,
        log,
        tag + " · Ограничение частоты. Обработка остановлена.",
      );
      return await message(
        env,
        user,
        "Оригинал зарегистрирован. Между проверками нужно подождать 30 секунд.",
      );
    }
    if (audit.error) throw audit.error;
    const a = audit.result;
    const report = [
      tag + " | Anti-Fraud",
      "Статус: " + a.status,
      "Уровень риска: " + a.risk,
      "Причина: " + a.explanation,
      ...a.violations,
      ...a.fragments.map((x) => "Фрагмент: " + x),
    ].join("\n");
    await deliver(env, log, report, tag + " · Anti-Fraud");
    if (a.status !== "SAFE" || mode === "check")
      return await deliver(
        env,
        user,
        report +
          (a.status === "SAFE"
            ? ""
            : "\nИсправьте шаблон и отправьте заново. Симуляция остановлена."),
        tag,
      );
    stage = "извлечение составов и проверка правил";
    const f = await extract(env, original.text);
    stage = "подготовка протокола";
    const match = play(f);
    const text = protocol(tag, match, await narration(env, match.stats));
    stage = "доставка протокола в группу";
    await deliver(env, log, text, tag);
    stage = "доставка протокола симеру";
    await deliver(env, user, text, tag);
  } catch (e) {
    const detail =
      e instanceof Quota
        ? "Gemini достигла лимита запросов. Попробуйте позже."
        : "Этап: " + stage + ".";
    const error = tag + " · Обработка остановлена. " + detail;
    await Promise.allSettled([
      message(env, user, error),
      message(env, log, error),
    ]);
  }
}
