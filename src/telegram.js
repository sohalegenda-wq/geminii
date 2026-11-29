export async function api(env, method, body, timeoutMs = 18000) {
  const form = body instanceof FormData;
  const r = await fetch(
    "https://api.telegram.org/bot" + env.BOT_TOKEN + "/" + method,
    {
      method: "POST",
      headers: form ? {} : { "content-type": "application/json" },
      body: form ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    },
  );
  const j = await r.json();
  if (!r.ok || j.ok !== true) throw Error("telegram");
  return j.result;
}
export const message = (env, id, text, extra = {}) =>
  api(env, "sendMessage", { chat_id: id, text, ...extra });
export function file(env, id, bytes, filename, caption) {
  const f = new FormData();
  f.set("chat_id", String(id));
  f.set("caption", caption);
  f.set(
    "document",
    new Blob([bytes], { type: "text/plain;charset=utf-8" }),
    filename,
  );
  return api(env, "sendDocument", f);
}
export const deliver = (env, id, text, title) =>
  text.length <= 3900
    ? message(env, id, text)
    : file(env, id, text, "protocol.txt", title);
export const LIMIT = 128 * 1024;
export async function readTemplate(env, m, inline) {
  if (!m.document) {
    if (!inline?.trim()) throw Error("input");
    return { text: inline, bytes: new TextEncoder().encode(inline) };
  }
  if (
    !/\.txt$/i.test(m.document.file_name || "") ||
    !(m.document.file_size > 0 && m.document.file_size <= LIMIT)
  )
    throw Error("input");
  const info = await api(env, "getFile", { file_id: m.document.file_id });
  if (!/^documents\/[\w.-]+$/.test(info.file_path) || info.file_size > LIMIT)
    throw Error("input");
  const r = await fetch(
    "https://api.telegram.org/file/bot" + env.BOT_TOKEN + "/" + info.file_path,
    { signal: AbortSignal.timeout(18000) },
  );
  if (!r.ok) throw Error("file");
  const bytes = new Uint8Array(await r.arrayBuffer());
  if (bytes.length !== m.document.file_size || bytes.length > LIMIT)
    throw Error("input");
  const text = new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: true,
  }).decode(bytes);
  if (!text.trim()) throw Error("input");
  return { text, bytes };
}
