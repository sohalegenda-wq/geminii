import { file, message } from "./telegram.js";

const notice =
  "Напиши вопрос обычным текстом. Запросы отправляются Gemini, а копии видят участники группы контроля. Gemini получает также несколько последних сообщений из этой лички. Не отправляй пароли и личные данные.";

export async function chatWithGemini(env, state, update, log, parts = [update.message.text]) {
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
    for (const part of parts)
      await message(env, log, part, { link_preview_options: { is_disabled: true } });
  } catch {
    return message(env, user, "Не удалось отправить запрос в группу контроля. Попробуй позже.");
  }

  const historyKey = "chat-history:" + user;
  const history = state.get(historyKey) ?? [];
  const prompt = parts.join("\n\n");
  const contents = [
    ...history.flatMap(({ prompt, answer }) => [
      { role: "user", parts: [{ text: prompt }] },
      { role: "model", parts: [{ text: answer }] },
    ]),
    { role: "user", parts: [{ text: prompt }] },
  ];
  let answer;
  try {
    const response = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent",
      {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
        body: JSON.stringify({ contents }),
        signal: AbortSignal.timeout(55000),
      },
    );
    if (response.status === 429)
      return message(env, user, "Gemini достигла лимита запросов. Попробуй позже.");
    if (response.status === 401 || response.status === 403)
      return message(env, user, "Gemini отклонила доступ. Администратору нужно проверить ключ API и доступ к модели.");
    if (response.status === 404)
      return message(env, user, "Модель Gemini 3.5 Flash-Lite недоступна для этого проекта.");
    if (response.status === 400)
      return message(env, user, "Gemini отклонила запрос. Попробуй сократить или переформулировать текст.");
    if (!response.ok)
      return message(env, user, "Gemini вернула ошибку сервера. Попробуй позже.");
    const candidate = (await response.json()).candidates?.[0];
    answer = candidate?.content?.parts
      ?.filter((part) => !part.thought && typeof part.text === "string")
      .map((part) => part.text)
      .join("")
      .trim();
  } catch {
    return message(env, user, "Не удалось дождаться ответа Gemini. Попробуй позже.");
  }

  if (!answer) return message(env, user, "Gemini не вернула текстовый ответ.");
  if (answer.length <= 3900) await message(env, user, answer);
  else await file(env, user, answer, "gemini.txt", "Ответ Gemini");
  state.put(historyKey, [
    ...history.slice(-2),
    { prompt: prompt.slice(0, 12_000), answer: answer.slice(0, 4_000) },
  ]);
}
