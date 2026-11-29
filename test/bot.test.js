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
  LOG_CHAT_ID: "-5",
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
test("устойчивая очередь принимает дубликат один раз", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ ok: true, result: true }),
  );
  const s = new Storage(),
    box = new Inbox({ storage: s }, env);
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
      models = [],
      s = new Storage();
    if (scenario === "rate") s.put("last", Date.now());
    t.mock.method(globalThis, "fetch", async (url, options) => {
      if (url.includes("googleapis.com")) {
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
        text: (scenario === "check" ? "/check" : "/sim") + "\n" + raw,
      },
      123,
    );
    assert.equal(await deliveries[0].document.text(), raw);
    assert.equal(deliveries[0].chat_id, "-5");
    assert.equal(
      models.length,
      {
        safe: 3,
        blocked: 1,
        suspicious: 1,
        "bad JSON": 1,
        quota: 1,
        "audit unavailable": 0,
        check: 1,
        "invalid roster": 2,
        rate: 0,
      }[scenario],
    );
    if (scenario === "safe") {
      assert.equal(deliveries.at(-2).text, deliveries.at(-1).text);
      assert.match(deliveries.at(-1).text, /Итоговый счёт:/);
      assert.equal(deliveries.at(-1).chat_id, 1);
    } else
      assert.ok(deliveries.every((d) => !d.text?.includes("Итоговый счёт:")));
  });
}
