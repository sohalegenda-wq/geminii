import { deliver, file, message } from "./telegram.js";

const MODEL = "gemini-3.1-flash-lite";
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function generate(env, contents) {
  const model = env.GEMINI_MODEL || MODEL;
  const url =
    "https://generativelanguage.googleapis.com/v1beta/models/" +
    encodeURIComponent(model) +
    ":generateContent";

  for (let attempt = 0; attempt < 2; attempt++) {
    let response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": env.GEMINI_API_KEY,
        },
        body: JSON.stringify({ contents, generationConfig: { maxOutputTokens: 1024, thinkingConfig: { thinkingLevel: "LOW" } } }),
        signal: AbortSignal.timeout(25000),
      });
    } catch (error) {
      if (attempt < 1) {
        await wait(400);
        continue;
      }
      return {
        error: "network",
        detail: String(error?.name || "fetch failed").slice(0, 120),
        model,
      };
    }

    const raw = await response.text();
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      data = null;
    }

    if (response.ok) {
      const answer = data?.candidates?.[0]?.content?.parts
        ?.filter((part) => !part.thought && typeof part.text === "string")
        .map((part) => part.text)
        .join("")
        .trim();
      return answer
        ? { answer }
        : {
            error: "empty",
            detail: data?.promptFeedback?.blockReason || "No text candidate",
            model,
          };
    }

    const detail = String(
      data?.error?.message || raw || "Empty API error response",
    ).slice(0, 700);

    if ((response.status === 429 || response.status >= 500) && attempt < 1) {
      await wait(700 * (attempt + 1));
      continue;
    }

    return { error: "http", status: response.status, detail, model };
  }
  return { error: "unknown", model };
}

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

  // Log the request in parallel so Telegram logging does not delay generation.
  const logPromise = deliver(env, log, sender, "Запрос пользователя " + user)
    .catch(() => null);

  const historyKey = "chat-history:" + user;
  const history = (await state.get(historyKey)) ?? [];
  const contents = [
    ...history.flatMap(({ prompt, answer }) => [
      { role: "user", parts: [{ text: prompt }] },
      { role: "model", parts: [{ text: answer }] },
    ]),
    { role: "user", parts: [{ text }] },
  ];

  const result = await generate(env, contents);
  if (!result.answer) {
    const diagnostic = [
      "Ошибка Gemini API",
      "Модель: " + (result.model || env.GEMINI_MODEL || MODEL),
      "HTTP: " + (result.status ?? "нет ответа"),
      "Причина: " + (result.detail || result.error || "unknown"),
    ].join("\n");
    try {
      await deliver(env, log, diagnostic, "Диагностика Gemini");
    } catch {}
    if (result.status === 401 || result.status === 403)
      return message(env, user, "Gemini отклонила доступ. Администратору нужно проверить API-ключ.");
    if (result.status === 404)
      return message(env, user, "Выбранная модель Gemini недоступна.");
    if (result.status === 429)
      return message(env, user, "Gemini временно ограничила запросы. Попробуй позже.");
    if (result.status >= 500)
      return message(env, user, "Сервер Gemini временно не отвечает (HTTP " + result.status + "). Запрос автоматически повторён один раз.");
    return message(env, user, "Gemini не смогла обработать запрос. Администратор получил код ошибки.");
  }

  await file(env, user, new TextEncoder().encode(result.answer), "ответ-gemini.txt", "Ответ Gemini");
  await state.put(historyKey, [
    ...history.slice(-2),
    { prompt: text.slice(0, 12_000), answer: result.answer.slice(0, 4_000) },
  ]);
}
