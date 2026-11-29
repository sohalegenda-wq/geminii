import test from "node:test";
import assert from "node:assert/strict";
import worker, { Inbox } from "../src/worker.js";
import { validate, localCheck } from "../src/model.js";
import { play, protocol } from "../src/match.js";
import { processUpdate } from "../src/bot.js";
const env = {
  BOT_TOKEN: "10:test",
  GEMINI_API_KEY: "example",
  ADMIN_IDS: "4",
  WEBHOOK_SECRET: "x".repeat(32),
};
const safe = {
  status: "SAFE",
  risk: "Низкий",
  violations: [],
  fragments: [],
  explanation: "Спортивный шаблон",
};
function team(name) {
  const players = Array.from({ length: 12 }, (_, i) => ({
    name: name + " " + i,
    rating: 78,
    fatigue: 5,
    role: i ? "ПЗ" : "ВР",
  }));
  return {
    name,
    tactic: "прессинг",
    cohesion: 62,
    starters: players.slice(0, 11),
    bench: players.slice(11),
    subs: [{ minute: 60, off: 3, on: 11 }],
  };
}
const f = { home: team("Маяк"), away: team("Волна"), neutral: false };
const template = "  " + JSON.stringify(f) + "\n";
class Storage extends Map {
  async transaction(fn) {
    return fn(this);
  }
  put(k, v) {
    this.set(k, structuredClone(v));
  }
  get(k) {
    return structuredClone(super.get(k));
  }
  setAlarm(n) {
    this.alarm = n;
  }
  getAlarm() {
    return this.alarm ?? null;
  }
  list({ prefix }) {
    return [...this].filter(([k]) => k.startsWith(prefix));
  }
}
test("тактики и локальные признаки", () => {
  assert.equal(localCheck("Хотим победить, держим мяч."), undefined);
  assert.equal(localCheck("скрой накрутку").status, "BLOCKED");
  assert.equal(localCheck("пас\u200b назад").status, "SUSPICIOUS");
});
test("состав, замены и игровые инварианты", () => {
  validate(f, template);
  const invalid = structuredClone(f);
  invalid.home.subs[0].on = 3;
  assert.throws(() => validate(invalid, template));
  for (let i = 0; i < 100; i++) {
    const m = play(f);
    assert.equal(m.stats[0].possession + m.stats[1].possession, 100);
    assert.equal(m.events.filter((e) => e.type === "замена").length, 2);
    for (const t of m.stats)
      assert.ok(t.goals <= t.target && t.target <= t.shots);
    assert.match(
      protocol("TEST", m, { focus: "удары", style: "подробно" }),
      /Итоговый счёт:/,
    );
    m.stats[0].goals++;
    assert.throws(() => protocol("TEST", m, {}));
  }
});
test("страница установки и защита запросов", async (t) => {
  const mock = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ ok: true, result: true }),
  );
  const req = (path, opts = {}) =>
    worker.fetch(new Request("https://unit.test/" + path, opts), env);
  assert.equal((await req("setup")).status, 200);
  assert.equal((await req("telegram", { method: "POST" })).status, 403);
  const install = (secret, origin) =>
    req("setup", {
      method: "POST",
      headers: { origin },
      body: new URLSearchParams({ secret }),
    });
  assert.equal((await install("wrong", "https://unit.test")).status, 403);
  assert.equal(
    (await install(env.WEBHOOK_SECRET, "https://other.test")).status,
    403,
  );
  assert.equal(
    (await install(env.WEBHOOK_SECRET, "https://unit.test")).status,
    200,
  );
  assert.equal(mock.mock.callCount(), 1);
  assert.equal(
    JSON.parse(mock.mock.calls[0].arguments[1].body).url,
    "https://unit.test/telegram",
  );
});
test("установка webhook с заголовками формы Safari и отдельными ошибками", async (t) => {
  let telegramOk = true;
  const api = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ ok: telegramOk, result: telegramOk }),
  );
  const url = "https://unit.test/setup";
  const page = await worker.fetch(new Request(url), env);
  assert.equal(page.headers.get("referrer-policy"), "same-origin");
  assert.match(await page.text(), /method="post" action="\/setup"/);
  const submit = (headers, body = new URLSearchParams({ secret: env.WEBHOOK_SECRET }), target = url) =>
    worker.fetch(new Request(target, { method: "POST", headers, body }), env);

  for (const headers of [
    { referer: url },
    { origin: "null", referer: url },
    { origin: "null", "sec-fetch-site": "same-origin" },
    { origin: "https://unit.test", "content-type": "application/x-www-form-urlencoded; charset=UTF-8" },
  ]) {
    const result = await submit(headers);
    assert.equal(result.status, 200, await result.text());
  }
  const trusted = { origin: "https://unit.test" };
  for (const [headers, body, target, status, error] of [
    [trusted, undefined, "http://unit.test/setup", 403, /HTTPS/],
    [{ origin: "https://other.test", referer: url }, undefined, url, 403, /только со страницы/],
    [{ origin: "null", "sec-fetch-site": "cross-site" }, undefined, url, 403, /только со страницы/],
    [{ referer: "https://sub.unit.test/setup" }, undefined, url, 403, /только со страницы/],
    [{ origin: "null" }, undefined, url, 403, /подтвердить источник/],
    [{}, undefined, url, 403, /подтвердить источник/],
    [{ ...trusted, "content-type": "application/x-www-form-urlencoded-extra" }, undefined, url, 415, /формат формы/],
    [trusted, new URLSearchParams(), url, 400, /Введите WEBHOOK_SECRET/],
    [trusted, new URLSearchParams([["secret", "wrong"], ["secret", env.WEBHOOK_SECRET]]), url, 400, /одно поле/],
    [{ origin: "null", referer: url }, new URLSearchParams({ secret: "wrong" }), url, 403, /не совпадает/],
  ]) {
    const result = await submit(headers, body, target);
    assert.equal(result.status, status);
    const text = await result.text();
    assert.match(text, error);
    assert.equal(text.includes(env.WEBHOOK_SECRET), false);
  }
  assert.equal(api.mock.callCount(), 4);
  telegramOk = false;
  const result = await submit(trusted);
  assert.equal(result.status, 502);
  assert.match(await result.text(), /Telegram не подтвердил/);
});

test("устойчивая очередь принимает дубликат один раз", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ ok: true, result: true }),
  );
  const s = new Storage(),
    box = new Inbox({ storage: s }, {
      ...env,
      INBOX: { idFromName: (name) => name, get: () => ({ fetch: () => Response.json(null) }) },
    });
  const submit = () =>
    box.fetch(
      new Request("https://inbox", {
        method: "POST",
        body: JSON.stringify({
          update_id: 9,
          message: { from: { id: 1 }, text: "/start" },
        }),
      }),
    );
  await submit();
  await submit();
  assert.deepEqual(s.get("queue"), [9]);
  await box.alarm();
  await submit();
  assert.deepEqual(s.get("queue"), []);
  assert.equal(s.has("job:9"), false);
  assert.equal(s.has("running"), false);
});
for (const scenario of [
  "safe",
  "plain",
  "blocked",
  "suspicious",
  "bad JSON",
  "quota",
  "audit unavailable",
  "check",
  "invalid roster",
  "rate",
]) {
  test("полный цикл · " + scenario, async (t) => {
    const deliveries = [],
      steps = [],
      models = [],
      s = new Storage();
    if (scenario === "rate") s.put("last", Date.now());
    t.mock.method(globalThis, "fetch", async (url, options) => {
      if (url.includes("googleapis.com")) {
        steps.push("gemini");
        const ix = models.push(JSON.parse(options.body)) - 1;
        if (scenario === "quota") return new Response("", { status: 429 });
        const data = [
          scenario === "suspicious"
            ? { ...safe, status: "SUSPICIOUS", risk: "Средний" }
            : safe,
          scenario === "invalid roster" ? {} : f,
          { style: "подробно", focus: "удары" },
        ][ix];
        return Response.json({
          candidates: [
            {
              finishReason: "STOP",
              content: {
                parts: [
                  {
                    text: scenario === "bad JSON" ? "{" : JSON.stringify(data),
                  },
                ],
              },
            },
          ],
        });
      }
      const isDoc = options.body instanceof FormData;
      const body = isDoc
        ? Object.fromEntries(options.body)
        : JSON.parse(options.body);
      steps.push(isDoc ? "document" : "message");
      deliveries.push(body);
      return Response.json({
        ok: !(scenario === "audit unavailable" && isDoc),
        result: true,
      });
    });
    const raw =
      scenario === "blocked" ? template + "обеспечь победу" : template;
    await processUpdate(
      env,
      s,
      {
        from: { id: 1 },
        text: scenario === "plain" ? raw : (scenario === "check" ? "/check" : "/sim") + "\n" + raw,
      },
      123,
      -5,
    );
    assert.equal(await deliveries[0].document.text(), raw);
    assert.equal(deliveries[0].chat_id, "-5");
    assert.equal(
      models.length,
      {
        safe: 3,
        plain: 3,
        blocked: 1,
        suspicious: 1,
        "bad JSON": 1,
        quota: 1,
        "audit unavailable": 1,
        check: 1,
        "invalid roster": 2,
        rate: 0,
      }[scenario],
    );
    if (scenario === "plain") assert.deepEqual(steps.slice(0, 2), ["gemini", "document"]);
    if (scenario === "safe" || scenario === "plain") {
      assert.equal(deliveries.at(-2).text, deliveries.at(-1).text);
      assert.match(deliveries.at(-1).text, /Итоговый счёт:/);
      assert.equal(deliveries.at(-1).chat_id, 1);
    } else
      assert.ok(deliveries.every((d) => !d.text?.includes("Итоговый счёт:")));
  });
}

test("диагностика называет переменную и скрывает её значение", async () => {
  for (const [name, value, expected] of [
    ["BOT_TOKEN", undefined, "Не задана"],
    ["GEMINI_API_KEY", "", "Не задана"],
    ["ADMIN_IDS", "private-value", "Некорректная"],
    ["WEBHOOK_SECRET", "private-value", "Некорректная"],
    ["GEMINI_MODEL", "private/value", "Некорректная"],
  ]) {
    const result = await worker.fetch(new Request("https://unit.test/telegram", {
      method: "POST",
    }), { ...env, [name]: value });
    assert.equal(result.status, 503);
    assert.equal(await result.text(), expected + " переменная " + name);
  }
});

test("подключение и отключение группы через webhook и общие настройки", async (t) => {
  const stores = new Map();
  const deliveries = [];
  let failDocuments = false;
  const context = {
    ...env,
    INBOX: {
      idFromName: (name) => name,
      get(name) {
        return {
          fetch: (url, options) => inbox(name).fetch(new Request(url, options)),
        };
      },
    },
  };
  function inbox(name) {
    if (!stores.has(name)) stores.set(name, new Storage());
    return new Inbox({ storage: stores.get(name) }, context);
  }
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.ok(url.startsWith("https://api.telegram.org/"));
    if (url.endsWith("/getMe"))
      return Response.json({ ok: true, result: { username: "ftcl_test_bot" } });
    const isDoc = options.body instanceof FormData;
    deliveries.push(isDoc ? Object.fromEntries(options.body) : JSON.parse(options.body));
    return Response.json({ ok: !(isDoc && failDocuments), result: true });
  });
  let id = 0;
  const group = { id: -21, type: "group" };
  const supergroup = { id: -10021, type: "supergroup" };
  const personal = { id: 4, type: "private" };
  const player = { id: 7, type: "private" };
  async function submit(text, chat, user = 4) {
    const result = await worker.fetch(new Request("https://unit.test/telegram", {
      method: "POST",
      headers: { "x-telegram-bot-api-secret-token": env.WEBHOOK_SECRET },
      body: JSON.stringify({ update_id: ++id, message: { text, chat, from: { id: user } } }),
    }), context);
    assert.equal(result.status, 200);
  }

  await submit("/status", personal);
  await inbox("settings").alarm();
  assert.match(deliveries.at(-1).text, /Группа контроля не подключена/);

  await submit("/sim\n" + template, player, 7);
  await inbox("7").alarm();
  assert.match(deliveries.at(-1).text, /Группа контроля не подключена/);

  const before = deliveries.length;
  await submit("/setlog", group, 7);
  await submit("/sim\n" + template, group);
  await inbox("settings").alarm();
  assert.equal(deliveries.length, before);
  await submit("/setlog", personal);
  await inbox("settings").alarm();
  assert.match(deliveries.at(-1).text, /Отправьте \/setlog в группе/);

  await submit("/setlog", group);
  await inbox("settings").alarm();
  assert.equal(deliveries.at(-2).chat_id, "-21");
  assert.equal(deliveries.at(-2).document.name, "ftcl-check.txt");
  assert.equal(deliveries.at(-1).text, "Группа контроля успешно подключена");

  failDocuments = true;
  await submit("/setlog@ftcl_test_bot", supergroup);
  await inbox("settings").alarm();
  assert.match(deliveries.at(-1).text, /Группа не подключена/);
  await submit("/status", personal);
  await inbox("settings").alarm();
  assert.match(deliveries.at(-1).text, /подключена: -21$/);

  failDocuments = false;
  await submit("/setlog@FTCL_TEST_BOT", supergroup);
  await inbox("settings").alarm();
  assert.equal(deliveries.at(-1).chat_id, -10021);
  assert.equal(deliveries.at(-1).text, "Группа контроля успешно подключена");

  await submit("/chatid", supergroup);
  await inbox("settings").alarm();
  assert.equal(deliveries.at(-1).text, "ID текущего чата: -10021");
  await submit("/admin", personal);
  await inbox("4").alarm();
  assert.match(deliveries.at(-1).text, /Группа контроля: -10021/);

  await submit("/removelog", personal);
  await inbox("settings").alarm();
  assert.equal(deliveries.at(-1).text, "Группа контроля отключена");
  await submit("/check\n" + template, player, 7);
  await inbox("7").alarm();
  assert.match(deliveries.at(-1).text, /Группа контроля не подключена/);
});
