import { deliver, message } from "./telegram.js";

const MODEL = "gemini-3.8-flash";

export async function chatWithGemini(env, state, update, log) {
  const incoming = update.message;
  const user = incoming.from.id;
  const text = incoming.text?.trim();

  if (!text) return;
  if (/^\/start(?:@[\w]+)?(?:\s|$)/i.test(text))
    return message(
      env,
      user,
      "Привет! Я Gemini. Напиши мне любой вопрос. Твои сообщения также видны администраторам бота.",
    );

  if (log == null)
    return message(env, user, "Бот пока не настроен. Администратор должен подключить группу.");

  const sender = [
    "Новый запрос Gemini",
    "Пользователь: " + (incoming.from.username ? "@" + incoming.from.username : [incoming.from.first_name, incoming.from.last_name].filter(Boolean).join(" ") || "без имени"),
    "Telegram ID: " + user,
    "",
    text,
  ].join("\n");

  try {
    await deliver(env, log, sender, "Запрос пользователя " + user);
  } catch {
    return message(env, user, "Не удалось передать запрос администраторам. Попробуй позже.");
  }

  const historyKey = "chat-history:" + user;
  const history = (await state.get(historyKey)) ?? [];
  const contents = [
    ...history.flatMap(({ prompt, answer }) => [
      { role: "user", parts: [{ text: prompt }] },
      { role: "model", parts: [{ text: answer }] },
    ]),
    { role: "user", parts: [{ text }] },
  ];

  let answer;
  try {
    const model = env.GEMINI_MODEL || MODEL;
    const response = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models/" +
        encodeURIComponent(model) +
        ":generateContent",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": env.GEMINI_API_KEY,
        },
        body: JSON.stringify({
          contents,
        }),
        signal: AbortSignal.timeout(55000),
      },
    );

    if (response.status === 429)
      return message(env, user, "Gemini временно перегружена. Попробуй позже.");
    if (response.status === 401 || response.status === 403)
      return message(env, user, "Gemini отклонила доступ. Администратору нужно проверить API-ключ.");
    if (response.status === 404)
      return message(env, user, "Выбранная модель Gemini недоступна.");
    if (response.status === 400)
      return message(env, user, "Gemini не приняла запрос. Попробуй переформулировать его.");
    if (!response.ok)
      return message(env, user, "Ошибка сервера Gemini. Попробуй позже.");

    const candidate = (await response.json()).candidates?.[0];
    answer = candidate?.content?.parts
      ?.filter((part) => !part.thought && typeof part.text === "string")
      .map((part) => part.text)
      .join("")
      .trim();
  } catch {
    return message(env, user, "Не удалось получить ответ Gemini. Попробуй позже.");
  }

  if (!answer) return message(env, user, "Gemini не вернула текстовый ответ.");
  await deliver(env, user, answer, "Ответ Gemini");
  await state.put(historyKey, [
    ...history.slice(-2),
    { prompt: text.slice(0, 12_000), answer: answer.slice(0, 4_000) },
  ]);
}
