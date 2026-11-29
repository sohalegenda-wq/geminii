import { file, message } from "./telegram.js";

const notice =
  "Напиши вопрос обычным текстом. Запросы отправляются Gemini, а копии видят участники группы контроля. Не отправляй пароли и личные данные.";

export async function chatWithGemini(env, state, update, log) {
  const { message: incoming } = update;
  const user = incoming.from.id;
  const text = incoming.text;
  const informed = "chat-notice:" + user;

  if (incoming.document || !text?.trim())
    return message(env, user, "Отправь вопрос текстом.");
  if (/^\/start(?:@[\w]+)?(?:\s|$)/i.test(text) || !state.get(informed)) {
    await message(env, user, notice, { reply_markup: { remove_keyboard: true } });
    state.put(informed, true);
    return;
  }
  if (text.trimStart().startsWith("/"))
    return message(env, user, "Просто напиши вопрос текстом.");
  if (log == null)
    return message(env, user, "Чат пока недоступен. Администратору нужно подключить группу через /setlog.");

  try {
    await message(env, log, text, { link_preview_options: { is_disabled: true } });
  } catch {
    return message(env, user, "Не удалось отправить запрос в группу контроля. Попробуй позже.");
  }

  let answer;
  try {
    const model = env.GEMINI_MODEL || "gemini-3.8-flash";
    const response = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models/" +
        encodeURIComponent(model) + ":generateContent",
      {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
        body: JSON.stringify({ contents: [{ role: "user", parts: [{ text }] }] }),
        signal: AbortSignal.timeout(55000),
      },
    );
    if (response.status === 429)
      return message(env, user, "Gemini достигла лимита запросов. Попробуй позже.");
    if (!response.ok) throw Error("Gemini");
    const candidate = (await response.json()).candidates?.[0];
    answer = candidate?.content?.parts
      ?.filter((part) => !part.thought && typeof part.text === "string")
      .map((part) => part.text)
      .join("")
      .trim();
  } catch {
    return message(env, user, "Gemini сейчас недоступна. Попробуй позже.");
  }

  if (!answer) return message(env, user, "Gemini не вернула текстовый ответ.");
  if (answer.length <= 3900) return message(env, user, answer);
  return file(env, user, answer, "gemini.txt", "Ответ Gemini");
}
